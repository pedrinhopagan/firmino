import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { EventPublisher } from "@orpc/server"
import { z } from "zod"
import type { GoogleStatus } from "@src/shared/google"
import { parse } from "@src/shared/parse"
import type { FirminoDatabase } from "../database"
import type { Observability } from "../observability"
import type { Triggers } from "../triggers"
import { registerCalendarTools } from "./calendar"
import { gmailApi, MailWatch, registerGmailTools } from "./gmail"
import { type GoogleClient, GoogleConsentError, type GoogleCredentials, GoogleGrantError, parseCredentials, refreshCredentials, revokeCredentials, startAuthorization } from "./google-oauth"

const refreshMarginMs = 60_000
const rateLimitRetryDelayMs = 400
const failure = z.looseObject({ error: z.looseObject({ message: z.string().optional() }).optional() })
const profile = z.looseObject({ emailAddress: z.string().min(1) })
const storedAccounts = z.array(z.string().min(1))

/** A Google API answered with an error status; `message` carries Google's own explanation, such as an API not enabled for the project. */
export class GoogleApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** Calls a Google API as one account and parses the answer. */
export type GoogleRequest = <Schema extends z.ZodType>(schema: Schema, url: string, init?: RequestInit) => Promise<z.output<Schema>>

/** The connected accounts as the agent's tools see them. */
export interface GoogleAccounts {
  /** The connected addresses, in the order they were connected. */
  list(): string[]
  /** The account the tool acts as: the one named, or the first connected when none is. */
  pick(account?: string): { account: string; request: GoogleRequest }
}

/** The `account` input every Gmail and Calendar tool takes. */
export const accountInput = z.string().trim().min(1).optional().describe("Which connected Google account to act as, by its address (google_accounts lists them). Defaults to the first account connected.")

function text(value: string) {
  return { content: [{ type: "text" as const, text: value }] }
}

/**
 * Firmino's Google connections: one consent per account for Gmail and Calendar, the stored tokens, the agent's tools and an e-mail watch per account for Gatilhos.
 * Until the user connects, it costs nothing: no request, no timer. Main opens the consent page because only it has the desktop session.
 */
export class Google implements GoogleAccounts {
  private accounts: string[] = []
  private error?: string
  private authorization?: ReturnType<typeof startAuthorization>
  private readonly refreshing = new Map<string, Promise<GoogleCredentials>>()
  private readonly watches = new Map<string, MailWatch>()
  private readonly publisher = new EventPublisher<{ status: GoogleStatus }>()

  constructor(
    private readonly database: FirminoDatabase,
    private readonly observability: Observability,
    private readonly triggers: Pick<Triggers, "deliver" | "mayMessage" | "wants">,
    private readonly openConsent: (url: string) => void,
    private readonly client?: GoogleClient,
  ) {}

  /** Restores the stored connections without calling Google, and starts the e-mail watches when a Gatilho needs them. */
  resume() {
    const stored = this.database.state.get("google.accounts")
    const accounts = stored ? parse(storedAccounts, JSON.parse(stored)) : []
    this.accounts = accounts.filter((account) => this.database.state.get(`google.credentials.${account}`))

    if (this.accounts.length !== accounts.length) {
      this.save()
    }

    this.publish()
    this.watchMail()
  }

  /** Opens Google's consent page for one more account, preselecting `loginHint`; an account already connected gets fresh tokens. */
  connect(loginHint?: string) {
    if (this.authorization) {
      return this.status()
    }

    if (!this.client) {
      this.error = "Este build do Firmino não tem o cliente OAuth do Google."
      this.publish()

      return this.status()
    }

    const authorization = startAuthorization(this.client, loginHint)
    this.authorization = authorization
    this.error = undefined
    this.publish()
    void this.complete(authorization)
    this.openConsent(authorization.authorizationUrl)

    return this.status()
  }

  /** Cancels a consent in progress. */
  cancel() {
    this.authorization?.cancel()
    this.authorization = undefined
    this.publish()
  }

  /** Revokes one account's connection and forgets its tokens. */
  async disconnect(account: string) {
    const stored = this.database.state.get(`google.credentials.${account}`)

    if (stored) {
      await revokeCredentials(parseCredentials(stored)).catch((error: unknown) => {
        this.observability.event({ name: "google.revokefailed", error })
      })
    }

    this.forget(account)
    this.error = undefined
    this.publish()
  }

  async *events(signal?: AbortSignal) {
    const live = this.publisher.subscribe("status", { signal })

    yield this.status()
    yield* live
  }

  /** Starts or stops each account's e-mail watch after a Gatilho changed. */
  watchMail() {
    for (const account of this.accounts) {
      this.watch(account).sync(true)
    }
  }

  close() {
    this.authorization?.cancel()

    for (const watch of this.watches.values()) {
      watch.close()
    }
  }

  list() {
    return [...this.accounts]
  }

  pick(account?: string) {
    const first = this.accounts[0]

    if (!first) {
      throw new Error("Google is not connected. Ask the user to connect it in Conexões.")
    }

    if (account === undefined) {
      return { account: first, request: this.requestAs(first) }
    }

    const chosen = this.accounts.find((candidate) => candidate.toLowerCase() === account.toLowerCase())

    if (!chosen) {
      throw new Error(`${account} is not connected. Connected Google accounts: ${this.accounts.join(", ")}`)
    }

    return { account: chosen, request: this.requestAs(chosen) }
  }

  registerTools(server: McpServer) {
    server.registerTool("google_accounts", {
      description: "List the Google accounts connected to Firmino, first (the default for Gmail and Calendar tools) first. Each one has its own Gmail and Calendar.",
      inputSchema: {},
    }, () => {
      if (this.accounts.length === 0) {
        return text("No Google account is connected. The user connects them in Conexões.")
      }

      return text(this.accounts.map((account, index) => index === 0 ? `${account} (default)` : account).join("\n"))
    })
    registerGmailTools(server, { google: this, triggers: this.triggers, observability: this.observability })
    registerCalendarTools(server, { google: this, triggers: this.triggers, observability: this.observability })
  }

  /** Calls a Google API with `account`'s tokens, refreshing them when they expire or Google rejects them, and parses the answer. */
  private requestAs(account: string): GoogleRequest {
    return async (schema, url, init) => {
      const response = await this.send(account, url, init, true)
      const payload: unknown = response.status === 204 ? {} : await response.json().catch(() => ({}))

      if (!response.ok) {
        throw new GoogleApiError(response.status, `Google answered ${response.status}: ${parse(failure, payload).error?.message ?? "unknown error"}`)
      }

      return parse(schema, payload)
    }
  }

  private async send(account: string, url: string, init: RequestInit | undefined, retry: boolean): Promise<Response> {
    const credentials = await this.credentials(account)
    const response = await fetch(url, { ...init, headers: { authorization: `Bearer ${credentials.accessToken}`, ...(init?.body ? { "content-type": "application/json" } : {}) } })

    if (!retry || (response.status !== 401 && response.status !== 429)) {
      return response
    }

    if (response.status === 401) {
      await this.refresh(account, credentials)
    } else {
      await Bun.sleep(rateLimitRetryDelayMs)
    }

    return this.send(account, url, init, false)
  }

  private async credentials(account: string) {
    const stored = this.database.state.get(`google.credentials.${account}`)

    if (!stored) {
      throw new Error(`Google account ${account} is not connected. Ask the user to connect it in Conexões.`)
    }

    const credentials = parseCredentials(stored)

    if (new Date(credentials.expiresAt).getTime() - Date.now() > refreshMarginMs) {
      return credentials
    }

    return this.refresh(account, credentials)
  }

  /** One refresh at a time per account, so parallel calls share it; a grant Google no longer accepts ends that account's connection. */
  private refresh(account: string, credentials: GoogleCredentials) {
    const client = this.client

    if (!client) {
      throw new Error("This Firmino build has no Google OAuth client")
    }

    const pending = this.refreshing.get(account)

    if (pending) {
      return pending
    }

    const refreshing = refreshCredentials(client, credentials).then((refreshed) => {
      // A disconnect during the refresh already forgot the tokens; saving these would bring them back.
      if (this.database.state.get(`google.credentials.${account}`)) {
        this.database.state.set(`google.credentials.${account}`, JSON.stringify(refreshed))
      }

      return refreshed
    }, (error: unknown) => {
      if (!(error instanceof GoogleGrantError)) {
        throw error
      }

      this.forget(account)
      this.error = `O Google encerrou o acesso do Firmino a ${account}. Conecte de novo.`
      this.publish()
      this.observability.event({ name: "google.grantended" })

      throw new Error(`Google ended Firmino's access to ${account}. Ask the user to connect it again in Conexões.`, { cause: error })
    }).finally(() => {
      this.refreshing.delete(account)
    })
    this.refreshing.set(account, refreshing)

    return refreshing
  }

  private async complete(authorization: ReturnType<typeof startAuthorization>) {
    try {
      const credentials = await authorization.credentials
      const response = await fetch(`${gmailApi}/profile`, { headers: { authorization: `Bearer ${credentials.accessToken}` } })

      if (!response.ok) {
        throw new GoogleApiError(response.status, `Google answered ${response.status} to the profile request`)
      }

      const { emailAddress } = parse(profile, await response.json())

      if (this.authorization !== authorization) {
        await revokeCredentials(credentials).catch(() => {})

        return
      }

      this.authorization = undefined
      this.database.state.set(`google.credentials.${emailAddress}`, JSON.stringify(credentials))

      if (!this.accounts.includes(emailAddress)) {
        this.accounts.push(emailAddress)
        this.save()
      }

      this.publish()
      this.observability.event({ name: "google.connected" })
      this.watch(emailAddress).sync(true)
    } catch (error) {
      if (this.authorization !== authorization) {
        return
      }

      this.authorization = undefined
      this.observability.event({ name: "google.connectfailed", error })
      this.error = error instanceof GoogleConsentError ? error.message : "O Google não concluiu a conexão. Tente de novo."
      this.publish()
    }
  }

  private watch(account: string) {
    let watch = this.watches.get(account)

    if (!watch) {
      watch = new MailWatch({ database: this.database, account, observability: this.observability, triggers: this.triggers, request: this.requestAs(account) })
      this.watches.set(account, watch)
    }

    return watch
  }

  private forget(account: string) {
    this.database.state.set(`google.credentials.${account}`, undefined)
    this.watches.get(account)?.sync(false)
    this.watches.delete(account)
    this.accounts = this.accounts.filter((candidate) => candidate !== account)
    this.save()
  }

  private save() {
    this.database.state.set("google.accounts", this.accounts.length > 0 ? JSON.stringify(this.accounts) : undefined)
  }

  private status(): GoogleStatus {
    return { accounts: [...this.accounts], connecting: !!this.authorization, ...(this.error ? { error: this.error } : {}) }
  }

  private publish() {
    this.publisher.publish("status", this.status())
  }
}
