import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { ORPCError } from "@orpc/server"
import { z } from "zod"
import { type ProviderAccount, providerAccount, type ProviderId, type ProviderStatus } from "@src/shared/conversation"
import { parse } from "@src/shared/parse"
import type { FirminoDatabase } from "../database"
import { adoptLoginShellPath } from "../login-shell-path"
import type { Observability } from "../observability"
import { claudeLogin, claudeStatus } from "./claude"
import { codexLogin, codexStatus } from "./codex"
import type { ProviderLaunch, ProviderLogin } from "./provider"

const drivers = {
  codex: { name: "Codex", binary: "codex", home: { variable: "CODEX_HOME", folder: ".codex" }, status: codexStatus, login: codexLogin },
  claude: { name: "Claude", binary: "claude", home: { variable: "CLAUDE_CONFIG_DIR", folder: ".claude" }, status: claudeStatus, login: claudeLogin },
} satisfies Record<ProviderId, unknown>

/** The accounts when T3 Code is not installed: each CLI's own home, the one a terminal uses. */
const defaultAccounts: ProviderAccount[] = [
  { id: "codex", provider: "codex", name: "Codex", enabled: true },
  { id: "claude", provider: "claude", name: "Claude", enabled: true },
]

const storedAccounts = z.array(providerAccount)

const t3Path = (value?: string) => value?.trim().replace(/^~(?=$|\/)/, homedir()) || undefined
/** T3 Code's provider instances, as its settings.json saves them. */
const t3Settings = z.object({
  providerInstances: z.record(z.string(), z.object({
    driver: z.string(),
    displayName: z.string().optional(),
    enabled: z.boolean().default(true),
    /** Variables T3 Code sets on the CLI; a Claude instance points CLAUDE_CONFIG_DIR at its home here. A sensitive one keeps its value in T3 Code's secrets. */
    environment: z.array(z.object({ name: z.string(), value: z.string().optional(), sensitive: z.boolean().default(false) })).default([]),
    config: z.object({ setupMode: z.string().optional(), binaryPath: z.string().optional(), homePath: z.string().optional(), shadowHomePath: z.string().optional() }).default({}),
  })).default({}),
})
const t3Drivers: Record<string, ProviderId> = { codex: "codex", claudeAgent: "claude" }
/** T3 Code's default instances keep Firmino's default ids, so the chosen account, its models and its session survive. */
const t3DefaultIds: Record<string, string> = { codex: "codex", claudeAgent: "claude" }

function readText(file: string) {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

/** The Codex and Claude accounts T3 Code has, as it runs them; undefined when T3 Code is not installed or its settings do not parse. */
function readT3Accounts() {
  const text = readText(join(t3Path(process.env.T3CODE_HOME) ?? join(homedir(), ".t3"), "userdata", "settings.json"))

  if (!text) {
    return undefined
  }

  const settings = (() => {
    try {
      return t3Settings.safeParse(JSON.parse(text))
    } catch {
      return undefined
    }
  })()

  if (!settings?.success) {
    return undefined
  }

  const accounts = Object.entries(settings.data.providerInstances).flatMap(([id, instance]): ProviderAccount[] => {
    const provider = t3Drivers[instance.driver]

    // A managed instance signs in with T3 Code's own ChatGPT client; its tokens never reach a home the Codex CLI reads.
    if (!provider || instance.config.setupMode === "managed") {
      return []
    }

    const variable = drivers[provider].home.variable
    const env = Object.fromEntries(instance.environment.flatMap((entry) => (entry.name.trim() && entry.value !== undefined && !entry.sensitive ? [[entry.name.trim(), entry.value]] : [])))
    // A shadow home holds the instance's own auth.json and links the rest to its shared home.
    const home = t3Path(env[variable]) ?? t3Path(instance.config.shadowHomePath) ?? t3Path(instance.config.homePath)
    const binary = t3Path(instance.config.binaryPath)
    delete env[variable]

    return [{
      id: t3DefaultIds[id] ?? id,
      provider,
      name: instance.displayName?.trim() || drivers[provider].name,
      ...(home ? { home: resolve(home) } : {}),
      ...(binary ? { binary } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      enabled: instance.enabled,
    }]
  })
  const providers = Object.keys(drivers)

  // T3 Code's order: Codex before Claude, each provider's default account first, the others by name.
  return accounts.toSorted((a, b) => providers.indexOf(a.provider) - providers.indexOf(b.provider) || Number(b.id === b.provider) - Number(a.id === a.provider) || a.name.localeCompare(b.name))
}

/**
 * The provider accounts Firmino can answer with: T3 Code's provider instances, run the way T3 Code runs them, each a provider CLI pointed at its own home.
 * T3 Code owns the list; Firmino owns the launch of each account's CLI, its status and its sign-in.
 */
export class ProviderAccounts {
  private path?: Promise<void>
  private readonly logins = new Map<string, ProviderLogin>()
  constructor(private readonly database: FirminoDatabase, private readonly observability: Observability, private readonly openPage: (url: string) => void) {}

  /** Adopts the login shell's PATH once, so the CLIs resolve as they do in a terminal. Call it before `launch`. */
  async ready() {
    this.path ??= this.observability.span({ name: "engine.loginshellpath" }, () => adoptLoginShellPath())
    await this.path
  }

  /** T3 Code's accounts, read again on every call so a change there reaches Firmino at once; the last ones seen while T3 Code is unreadable. */
  list() {
    const t3 = readT3Accounts()

    if (t3) {
      return this.save(t3)
    }

    const stored = this.database.state.get("accounts")

    if (stored) {
      return parse(storedAccounts, JSON.parse(stored))
    }

    return defaultAccounts
  }

  /** How to start the account's CLI; throws when the account is off or its CLI is missing. */
  launch(id: string) {
    const account = this.get(id)
    const executable = this.executable(account)

    if (!account.enabled) {
      throw new ORPCError("PRECONDITION_FAILED", { message: `A conta ${account.name} está desativada no T3 Code` })
    }

    if (!executable) {
      throw new ORPCError("PRECONDITION_FAILED", { message: `${drivers[account.provider].name} não está instalado` })
    }

    return { account, executable, env: this.env(account) }
  }

  async status() {
    await this.ready()

    return await Promise.all(this.list().map((account) => this.observability.span({ name: "provider.status", attributes: { provider: account.provider } }, () => this.accountStatus(account)).catch((): ProviderStatus => ({ account, installed: true, loggedIn: false, models: [] }))))
  }

  /** Opens the account's sign-in page, yields it, and returns once the CLI saved the login. Aborting cancels the sign-in. */
  async *login(id: string, signal?: AbortSignal) {
    await this.ready()
    const { account, ...launch } = this.launch(id)
    this.logins.get(id)?.cancel()
    const login = await drivers[account.provider].login(launch)
    this.logins.set(id, login)
    signal?.addEventListener("abort", login.cancel)

    try {
      this.openPage(login.url)
      yield { url: login.url }
      await login.done
      this.observability.event({ name: "provider.loggedin", attributes: { provider: account.provider } })
    } finally {
      signal?.removeEventListener("abort", login.cancel)
      login.cancel()

      if (this.logins.get(id) === login) {
        this.logins.delete(id)
      }
    }
  }

  loginCode(id: string, code: string) {
    const login = this.logins.get(id)

    if (!login?.submitCode) {
      throw new ORPCError("PRECONDITION_FAILED", { message: "Nenhum login do Claude em andamento nesta conta" })
    }

    login.submitCode(code)
  }

  private get(id: string) {
    const account = this.list().find((known) => known.id === id)

    if (!account) {
      throw new ORPCError("NOT_FOUND", { message: "Conta não encontrada" })
    }

    return account
  }

  private save(accounts: ProviderAccount[]) {
    const saved = JSON.stringify(accounts)

    if (this.database.state.get("accounts") !== saved) {
      this.database.state.set("accounts", saved)
    }

    return accounts
  }

  private executable(account: ProviderAccount) {
    return Bun.which(account.binary ?? drivers[account.provider].binary, { PATH: process.env.PATH ?? "" }) ?? undefined
  }

  /** The same variables T3 Code sets on the account's CLI. */
  private env(account: ProviderAccount): ProviderLaunch["env"] {
    return { ...account.env, ...(account.home ? { [drivers[account.provider].home.variable]: account.home } : {}) }
  }

  private async accountStatus(account: ProviderAccount): Promise<ProviderStatus> {
    const executable = this.executable(account)

    if (!account.enabled || !executable) {
      return { account, installed: !!executable, loggedIn: false, models: [] }
    }

    return { account, ...(await drivers[account.provider].status({ executable, env: this.env(account) })) }
  }
}
