import { EventPublisher, ORPCError } from "@orpc/server"
import type { ProviderChoice } from "@src/shared/conversation"
import { parse } from "@src/shared/parse"
import { type RefineJob, refineRecord, type RefineSettings, refineSettings } from "@src/shared/prompt-refine"
import type { Conversation } from "./conversation"
import type { FirminoDatabase } from "./database"
import type { Observability } from "./observability"
import { codexSocket, codexText } from "./providers/codex"
import { errorMessage, type ProviderSession } from "./providers/provider"
import type { ProviderAccounts } from "./providers/provider-accounts"
import { providerSessions } from "./providers/sessions"
import { discoverSkills } from "./skills"
import { copyText, focusedDraft, selectedText, type T3Draft, writeDraft } from "./t3-draft"

type Excerpt = Pick<T3Draft, "prompt" | "start" | "end">

const defaultSkill = "empirical"
const partialRule = "## Trecho marcado\n\nO rascunho chega com um trecho entre <trecho> e </trecho>. Reescreva só esse trecho; o resto do rascunho é contexto e não deve aparecer na resposta. Devolva apenas o novo trecho, sem as marcas."

export class PromptRefine {
  private job: RefineJob | null = null
  private readonly publisher = new EventPublisher<{ job: RefineJob | null }>()

  constructor(private readonly database: FirminoDatabase, private readonly observability: Observability, private readonly accounts: ProviderAccounts, private readonly conversation: Conversation) {
    void this.connect()
  }

  settings(): RefineSettings {
    const stored = this.database.state.get("refine.settings")
    const saved = stored === undefined ? undefined : parse(refineSettings, JSON.parse(stored))
    const enabled = saved && this.accounts.list().some((account) => account.enabled && account.id === saved.choice.account)

    return { choice: enabled ? saved.choice : this.conversation.active(), skill: saved?.skill ?? defaultSkill }
  }

  configure(settings: RefineSettings) {
    this.accounts.launch(settings.choice.account)
    this.database.state.set("refine.settings", JSON.stringify(settings))
    void this.connect()

    return this.settings()
  }

  last() {
    const stored = this.database.state.get("refine.last")

    if (stored === undefined) {
      return null
    }

    return parse(refineRecord, JSON.parse(stored))
  }

  async *events(signal?: AbortSignal) {
    const live = this.publisher.subscribe("job", { signal })

    yield this.job
    yield* live
  }

  start() {
    if (this.job?.status === "capturing" || this.job?.status === "refining") {
      throw new ORPCError("CONFLICT", { message: "Já há um prompt sendo refinado." })
    }

    this.publish({ status: "capturing" })
    void this.observability.span({ name: "refine.run" }, () => this.run())
  }

  private async run() {
    try {
      const draft = await focusedDraft()
      const result = draft ? await this.intoDraft(target(draft)) : await this.intoClipboard()
      this.publish({ status: "done", ...result })
    } catch (error) {
      this.publish({ status: "failed", error: errorMessage(error) })
      this.observability.event({ name: "refine.failed", error })
    }
  }

  private async intoDraft(draft: T3Draft) {
    const original = draft.prompt.slice(draft.start, draft.end)
    const refined = await this.refineText(original, draft)
    const destination = await writeDraft(draft, refined) ? "draft" : "changed"

    if (destination === "changed") {
      await copyText(refined)
    }

    return { original, refined, destination } as const
  }

  private async intoClipboard() {
    const original = (await selectedText()).trim()

    if (!original) {
      throw new Error("Selecione o texto antes do Alt+R.")
    }

    const refined = await this.refineText(original, { prompt: original, start: 0, end: original.length })
    await copyText(refined)

    return { original, refined, destination: "clipboard" } as const
  }

  private async refineText(original: string, draft: Excerpt) {
    this.publish({ status: "refining", original })
    const refined = await this.refine(draft)
    this.database.state.set("refine.last", JSON.stringify({ original, refined, at: new Date().toISOString() }))

    return refined
  }

  private async refine(draft: Excerpt) {
    const { choice, skill: skillName } = this.settings()
    const { account, ...launch } = this.accounts.launch(choice.account)
    const skill = discoverSkills(account).find((known) => known.name.toLowerCase() === skillName.toLowerCase())

    if (!skill) {
      throw new Error(`Não encontrei a skill ${skillName}.`)
    }

    const request = refineRequest(draft)
    const instructions = request.partial ? `${skill.body}\n\n${partialRule}` : skill.body
    const turn = { text: request.text, ...model(choice) }
    const reply = account.provider === "codex" ? await codexText(launch, { instructions, ...turn }) : await sessionReply(providerSessions[account.provider]({ launch, onSession: () => {}, instructions }), turn)

    if (!reply.trim()) {
      throw new Error("O agente devolveu um prompt vazio.")
    }

    return reply.trim()
  }

  private async connect() {
    try {
      const { account, ...launch } = this.accounts.launch(this.settings().choice.account)

      if (account.provider === "codex") {
        await codexSocket(launch)
      }
    } catch (error) {
      this.observability.event({ name: "refine.connect.failed", error })
    }
  }

  private publish(job: RefineJob | null) {
    this.job = job
    this.publisher.publish("job", job)
  }
}

function target(draft: T3Draft): T3Draft {
  const chosen = draft.prompt.slice(draft.start, draft.end).trim() ? draft : { ...draft, start: 0, end: draft.prompt.length }
  const selected = draft.prompt.slice(chosen.start, chosen.end)
  const text = selected.trim()

  if (!text) {
    throw new Error("O rascunho desta thread está vazio.")
  }

  const start = chosen.start + selected.indexOf(text)

  return { ...draft, start, end: start + text.length }
}

function refineRequest({ prompt, start, end }: Excerpt) {
  const before = prompt.slice(0, start)
  const selected = prompt.slice(start, end)
  const after = prompt.slice(end)

  if (!before.trim() && !after.trim()) {
    return { partial: false, text: selected }
  }

  return { partial: true, text: `${before}<trecho>${selected}</trecho>${after}` }
}

async function sessionReply(session: ProviderSession, turn: Parameters<ProviderSession["turn"]>[0]) {
  let reply = ""

  try {
    const result = await session.turn(turn, {
      delta: (text) => {
        reply += text
      },
      work: () => {},
      ask: async () => undefined,
    })

    if (result.outcome !== "completed") {
      throw new Error(result.error ?? "O agente não concluiu o refino.")
    }
  } finally {
    session.close()
  }

  return reply
}

function model(choice: ProviderChoice) {
  return { ...(choice.model ? { model: choice.model } : {}), ...(choice.effort ? { effort: choice.effort } : {}) }
}
