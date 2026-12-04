import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ProviderChoice } from "@src/shared/conversation"
import type { RefineSettings as Settings } from "@src/shared/prompt-refine"
import { chatQueries } from "../chat/chat-queries"
import { ChoicePicker } from "../chat/provider-picker"
import { CopyButton } from "../chat/turn"
import type { EngineClient } from "../engine-client"
import { SettingsRow, SettingsSection, settingsEmptyClassName, settingsErrorClassName, settingsGroupClassName } from "../ui/settings-section"

const settingsKey = ["refine", "settings"]
const lastKey = ["refine", "last"]
const when = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" })

export function RefineSettings({ client }: { client: EngineClient }) {
  const queryClient = useQueryClient()
  const settings = useQuery({ queryKey: settingsKey, queryFn: () => client.refine.settings(), staleTime: 0 })
  const skills = useQuery(chatQueries.skills(client))
  const last = useQuery({ queryKey: lastKey, queryFn: () => client.refine.last(), staleTime: 0 })
  const configure = useMutation({
    mutationFn: (next: Settings) => client.refine.configure(next),
    onSuccess: (saved) => queryClient.setQueryData(settingsKey, saved),
  })
  const current = settings.data
  const error = settings.error ?? configure.error

  return (
    <>
      <SettingsSection title="Agente" description="No campo de prompt do T3 Code, aperte Alt+R. Sem seleção, refina o prompt todo; com seleção, só o trecho marcado. O resultado volta ao rascunho da mesma thread, numa sessão separada, sem histórico, memória nem ferramentas do Firmino. Em outro app, selecione o texto antes: o resultado vai só para a área de transferência.">
        <div className={settingsGroupClassName}>
          {current && (
            <>
              <SettingsRow title="Modelo">
                <div className="flex min-w-0 max-w-64 justify-end">
                  <ChoicePicker client={client} choice={current.choice} pending={configure.isPending} error={null} onChoose={(choice: ProviderChoice) => configure.mutate({ ...current, choice })} />
                </div>
              </SettingsRow>
              <SettingsRow title="Skill" description="As instruções que o agente segue.">
                <select className="h-7 max-w-48 rounded-md border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Skill" value={current.skill} disabled={configure.isPending} onChange={(event) => configure.mutate({ ...current, skill: event.target.value })}>
                  {[...new Set([current.skill, ...(skills.data ?? []).map((skill) => skill.name)])].map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </SettingsRow>
            </>
          )}
          {error && <p className={settingsErrorClassName} role="alert">{error.message}</p>}
        </div>
      </SettingsSection>
      <SettingsSection title="Último refino">
        {last.data ? (
          <div className={settingsGroupClassName}>
            <RecordText title="Original" text={last.data.original} />
            <RecordText title={`Refinado em ${when.format(new Date(last.data.at))}`} text={last.data.refined} />
          </div>
        ) : (
          <p className={settingsEmptyClassName}>Nenhum prompt refinado ainda.</p>
        )}
      </SettingsSection>
    </>
  )
}

function RecordText({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <p className="m-0 text-xs font-medium text-muted-foreground">{title}</p>
        <CopyButton text={text} label={`Copiar ${title.toLowerCase()}`} />
      </div>
      <p className="m-0 max-h-40 overflow-y-auto text-sm whitespace-pre-wrap text-foreground select-text">{text}</p>
    </div>
  )
}
