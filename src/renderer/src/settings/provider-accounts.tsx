import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useRef, useState } from "react"
import type { ProviderId, ProviderStatus } from "@src/shared/conversation"
import { AccountIcon, badgedAccounts, providerNames, statusLabel } from "../chat/provider-picker"
import { chatQueries } from "../chat/chat-queries"
import type { EngineClient } from "../engine-client"
import { Button } from "../ui/button"
import { SettingsSection, settingsErrorClassName, settingsGroupClassName, settingsNoteClassName } from "../ui/settings-section"

const inputClassName = "h-8 min-w-0 flex-1 rounded-md border bg-background px-2.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
const homeNames: Record<ProviderId, string> = { codex: "CODEX_HOME", claude: "CLAUDE_CONFIG_DIR" }

/** Refetches the statuses and the active account, which every change here can move. */
function useRefresh() {
  const queryClient = useQueryClient()

  return () => queryClient.invalidateQueries({ queryKey: ["providers"] })
}

/** The provider accounts: T3 Code's provider instances, each a CLI pointed at its own home folder, with its own login. T3 Code adds, removes and turns them on or off. */
export function ProviderAccounts({ client }: { client: EngineClient }) {
  const statuses = useQuery(chatQueries.providers(client))
  const badged = badgedAccounts(statuses.data)

  return (
    <SettingsSection title="Contas" description="As mesmas contas do T3 Code. Para adicionar, remover ou desativar uma, use Configurações → Fornecedores no T3 Code.">
      <div className={settingsGroupClassName}>
        {statuses.isPending && <p className={settingsNoteClassName}>Verificando as contas…</p>}
        {statuses.error && <p className={settingsErrorClassName} role="alert">{statuses.error.message}</p>}
        {statuses.data?.length === 0 && <p className={settingsNoteClassName}>O T3 Code não tem contas do Codex ou do Claude.</p>}
        {statuses.data?.map((status) => <AccountRow key={status.account.id} client={client} status={status} badged={badged.has(status.account.id)} />)}
      </div>
    </SettingsSection>
  )
}

function AccountRow({ client, status, badged }: { client: EngineClient; status: ProviderStatus; badged: boolean }) {
  const { account } = status
  const login = useLogin(client, account.id)
  const canLogin = account.enabled && status.installed && !status.loggedIn

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-3 px-3 py-2.5">
        <div className={`flex min-w-0 flex-1 items-center gap-3 ${account.enabled ? "" : "opacity-64"}`} title={`${homeNames[account.provider]}: ${account.home ?? `padrão do ${providerNames[account.provider]}`}`}>
          <AccountIcon account={account} badged={badged} className="size-5" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="m-0 truncate text-sm font-medium text-foreground">{account.name}</p>
            <p className="m-0 truncate text-xs text-muted-foreground" role="status">{statusLabel(status)}</p>
          </div>
        </div>
        {canLogin && !login.running && <Button variant="secondary" onClick={login.start}>Entrar</Button>}
      </div>
      {login.running && <LoginInProgress client={client} provider={account.provider} id={account.id} url={login.url} onCancel={login.cancel} />}
      {login.error && <p className={settingsErrorClassName} role="alert">{login.error}</p>}
    </div>
  )
}

/** A sign-in runs while its stream is open; closing the stream cancels it. */
function useLogin(client: EngineClient, id: string) {
  const refresh = useRefresh()
  const controller = useRef<AbortController>(undefined)
  const [url, setUrl] = useState<string>()
  const login = useMutation({
    mutationFn: async () => {
      const aborter = new AbortController()
      controller.current = aborter

      for await (const event of await client.providers.login({ id }, { signal: aborter.signal })) {
        setUrl(event.url)
      }
    },
    onSettled: () => {
      setUrl(undefined)
      void refresh()
    },
  })
  const cancelled = controller.current?.signal.aborted

  return {
    running: login.isPending,
    url,
    error: login.error && !cancelled ? login.error.message : undefined,
    start: () => login.mutate(),
    cancel: () => controller.current?.abort(),
  }
}

function LoginInProgress({ client, provider, id, url, onCancel }: { client: EngineClient; provider: ProviderId; id: string; url?: string; onCancel: () => void }) {
  const [code, setCode] = useState("")
  const send = useMutation({ mutationFn: () => client.providers.loginCode({ id, code }) })

  function submit(event: FormEvent) {
    event.preventDefault()
    send.mutate()
  }

  return (
    <div className="flex flex-col gap-2 px-3 pb-2.5">
      <p className="m-0 text-xs text-muted-foreground" role="status">
        {url ? "A página de login abriu no seu navegador. " : "Abrindo a página de login… "}
        {url && <a className="text-foreground underline underline-offset-2" href={url} target="_blank" rel="noreferrer">Abrir de novo</a>}
      </p>
      {provider === "claude" && url && (
        <form className="flex items-center gap-2" onSubmit={submit}>
          <input className={inputClassName} value={code} placeholder="Cole aqui o código que o Claude mostrou" aria-label="Código do Claude" onChange={(event) => setCode(event.target.value)} />
          <Button type="submit" disabled={!code.trim() || send.isPending}>Enviar</Button>
        </form>
      )}
      {send.error && <p className="m-0 text-xs text-destructive-foreground" role="alert">{send.error.message}</p>}
      <div className="flex justify-end">
        <Button variant="ghost" onClick={onCancel}>Cancelar login</Button>
      </div>
    </div>
  )
}
