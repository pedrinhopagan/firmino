import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { EventPublisher, ORPCError } from "@orpc/server"
import { z } from "zod"
import type { ConversationEvent, ConversationMessage, FavoriteModel, MessageImageMimeType, MessageImageUpload, ProviderChoice, QuestionAnswers, TurnOutcome, WorkEntry } from "@src/shared/conversation"
import { favoriteModel, providerEffort } from "@src/shared/conversation"
import { parse } from "@src/shared/parse"
import type { FirminoDatabase } from "./database"
import type { FirminoMcpConnection } from "./firmino-mcp"
import type { Memory } from "./memory"
import type { Observability } from "./observability"
import { errorMessage, firminoInstructions, type ProviderSession, type TurnImage, type TurnListener, type TurnResult, type WorkUpdate } from "./providers/provider"
import type { ProviderAccounts } from "./providers/provider-accounts"
import { providerSessions } from "./providers/sessions"
import { localMinute } from "./routines"
import { discoverSkills, expandSkills } from "./skills"

const storedFavorites = z.string().transform((value): unknown => JSON.parse(value)).pipe(z.array(favoriteModel))

const speakers = { user: "Usuário", assistant: "Firmino" }
const imageExtensions: Record<MessageImageMimeType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
}
const maxImageBytes = 20 * 1024 * 1024

export interface QueuedTurn {
  text: string
  images?: TurnImage[]
  routine?: string
  trigger?: string
}

type Framed = Pick<ConversationMessage, "role" | "text" | "routine" | "trigger" | "images">

export interface TurnEnd extends TurnResult, Pick<ConversationMessage, "routine" | "trigger"> {
  reply?: string
}

async function saveImages(directory: string, uploads: MessageImageUpload[]): Promise<TurnImage[]> {
  if (uploads.length === 0) {
    return []
  }

  await mkdir(directory, { recursive: true })

  return Promise.all(uploads.map(async (upload) => {
    const bytes = Buffer.from(upload.data, "base64")

    if (bytes.length === 0 || bytes.length > maxImageBytes) {
      throw new ORPCError("PAYLOAD_TOO_LARGE", { message: "Cada imagem precisa ter até 20 MB." })
    }

    const path = join(directory, `${crypto.randomUUID()}.${imageExtensions[upload.mimeType]}`)
    await Bun.write(path, bytes)

    return { path, mimeType: upload.mimeType, data: bytes.toString("base64") }
  }))
}

function speaker(message: Framed) {
  if (message.routine) {
    return "Rotina"
  }

  if (message.trigger) {
    return "Gatilho"
  }

  return speakers[message.role]
}

function framed(message: Framed) {
  if (message.routine) {
    return `Rotina "${message.routine}" disparou agora:\n\n${message.text}`
  }

  if (message.trigger) {
    return `Gatilho "${message.trigger}" disparou agora; esta mensagem não foi escrita pelo usuário:\n\n${message.text}`
  }

  return message.text
}

function transcriptBody(message: Framed) {
  const text = framed(message)

  if (!message.images?.length) {
    return text
  }

  return [text, `[Imagens anexadas: ${message.images.join(", ")}]`].filter(Boolean).join("\n")
}

function withTranscript(unseen: Framed[], text: string) {
  const spoken = unseen.filter((message) => message.text || message.images?.length)

  if (spoken.length === 0) {
    return text
  }

  const transcript = spoken.map((message) => `${speaker(message)}: ${transcriptBody(message)}`).join("\n\n")

  return `Mensagens anteriores desta conversa, que você ainda não viu:\n\n${transcript}\n\nMensagem atual:\n\n${text}`
}

/** The user's local date, time and timezone, so the agent can place "daqui a 2 minutos" and "amanhã às 9h". */
function clock(now: Date) {
  return `Agora: ${localMinute(now)}, ${now.toLocaleDateString("pt-BR", { weekday: "long" })} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`
}

/** The turn in progress: what a Renderer that connects mid-turn replays, and the questions waiting for the user. */
interface RunningTurn {
  session: ProviderSession
  started: ConversationEvent
  reply: string
  /** Each step of the work by id, in the order it started. */
  work: Map<string, WorkEntry>
  /** Closes each open question by id, with the user's answers or with nothing to dismiss it. */
  asking: Map<string, (answers?: QuestionAnswers) => void>
}

/** The one conversation Firmino keeps: its messages, the provider account that answers and the turn in progress. Each account keeps its own session. */
export class Conversation {
  private readonly sessions = new Map<string, ProviderSession>()
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly publisher = new EventPublisher<{ event: ConversationEvent }>({ maxBufferedEvents: Number.POSITIVE_INFINITY })
  private running?: RunningTurn
  /** Settles when the turn in progress ends. */
  private idle: Promise<TurnOutcome> = Promise.resolve("completed")

  constructor(private readonly database: FirminoDatabase, private readonly observability: Observability, private readonly accounts: ProviderAccounts, private readonly memory: Memory, private readonly mcp: FirminoMcpConnection, private readonly attachmentsDirectory: string, private readonly providerIdleMs: number, private readonly onTurnEnd: (end: TurnEnd) => void) {}

  async send(input: { text: string; images?: MessageImageUpload[] }) {
    await this.accounts.ready()

    if (this.running) {
      throw new ORPCError("TURN_RUNNING")
    }

    const images = await saveImages(this.attachmentsDirectory, input.images ?? [])

    if (this.running) {
      throw new ORPCError("TURN_RUNNING")
    }

    return this.start({ text: input.text, ...(images.length > 0 ? { images } : {}) }).message
  }

  skills() {
    const enabled = this.accounts.list().filter((account) => account.enabled)
    const chosen = this.database.state.get("account")
    const account = enabled.find((known) => known.id === chosen) ?? enabled[0]

    return discoverSkills(account).map(({ name, description }) => ({ name, description }))
  }

  /**
   * Runs a Rotina or Gatilho turn once the turn in progress ends; resolves with its outcome, or with nothing when `claim` skips it.
   * `claim` runs in the same tick the turn starts, so no user message starts in between and the turn it returns is current.
   */
  async runQueued(claim: () => QueuedTurn | undefined) {
    await this.accounts.ready()

    while (this.running) {
      await this.idle
    }

    const turn = claim()

    if (!turn) {
      return undefined
    }

    return await this.start(turn).finished
  }

  /** Dismisses the open questions first, so a provider waiting on them can stop. */
  async interrupt() {
    const running = this.running

    if (!running) {
      return
    }

    for (const close of running.asking.values()) {
      close()
    }

    await running.session.interrupt()
  }

  /** Answers an open question of the turn in progress; without answers, dismisses it. */
  answer(id: string, answers?: QuestionAnswers) {
    const close = this.running?.asking.get(id)

    if (!close) {
      throw new ORPCError("NOT_FOUND", { message: "Essa pergunta já foi fechada." })
    }

    close(answers)
  }

  async *events(signal?: AbortSignal) {
    const live = this.publisher.subscribe("event", { signal, maxBufferedEvents: Number.POSITIVE_INFINITY })
    const running = this.running
    // Taken in the same tick as the subscription, so the snapshot and the live events neither overlap nor leave a gap.
    const snapshot: ConversationEvent[] = running ? [running.started, { type: "delta", text: running.reply }, ...Array.from(running.work.values(), (entry) => ({ type: "work" as const, entry }))] : []

    yield* snapshot
    yield* live
  }

  /** The chosen account, or the first one on when the chosen one was turned off or removed. */
  active(): ProviderChoice {
    const enabled = this.accounts.list().filter((account) => account.enabled)
    const chosen = this.database.state.get("account")
    const account = enabled.find((known) => known.id === chosen) ?? enabled[0]

    if (!account) {
      throw new ORPCError("PRECONDITION_FAILED", { message: "Nenhuma conta de fornecedor ativa. Ative uma nas configurações de fornecedores do T3 Code." })
    }

    const model = this.database.state.get(`model.${account.id}`)
    const storedEffort = this.database.state.get(`effort.${JSON.stringify([account.id, model ?? null])}`)
    const effort = storedEffort === undefined ? undefined : parse(providerEffort, storedEffort)

    return { account: account.id, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
  }

  /** Saves the choice for the next turn; the turn in progress keeps the account and the model it started with, as in T3 Code. */
  choose(choice: ProviderChoice) {
    // Throws for an account that is missing, off, or whose CLI is not installed.
    this.accounts.launch(choice.account)
    this.database.state.set("account", choice.account)
    this.database.state.set(`model.${choice.account}`, choice.model)

    if (choice.effort !== undefined) {
      this.database.state.set(`effort.${JSON.stringify([choice.account, choice.model ?? null])}`, choice.effort)
    }

    return this.active()
  }

  favorites() {
    const stored = this.database.state.get("favorites")

    if (stored === undefined) {
      return []
    }

    return parse(storedFavorites, stored)
  }

  toggleFavorite(toggled: FavoriteModel) {
    const current = this.favorites()
    const kept = current.filter((favorite) => favorite.account !== toggled.account || favorite.model !== toggled.model)
    const favorites = kept.length < current.length ? kept : [...current, toggled]
    this.database.state.set("favorites", JSON.stringify(favorites))

    return favorites
  }

  close() {
    for (const session of this.sessions.values()) {
      session.close()
    }
  }

  private session(accountId: string) {
    clearTimeout(this.idleTimers.get(accountId))
    const { account, ...launch } = this.accounts.launch(accountId)
    const existing = this.sessions.get(accountId)

    if (existing) {
      return { account, session: existing }
    }

    const resume = this.database.state.get(`session.${accountId}`)
    const session = providerSessions[account.provider]({
      launch,
      ...(resume ? { resume } : {}),
      onSession: (id) => this.database.state.set(`session.${accountId}`, id),
      mcp: this.mcp,
      instructions: firminoInstructions,
    })
    this.sessions.set(accountId, session)

    return { account, session }
  }

  private closeWhenIdle(accountId: string, provider: string) {
    this.idleTimers.set(accountId, setTimeout(() => {
      this.idleTimers.delete(accountId)
      this.sessions.get(accountId)?.close()
      this.sessions.delete(accountId)
      this.observability.event({ name: "provider.idleclosed", attributes: { provider } })
    }, this.providerIdleMs))
  }

  private start(turn: QueuedTurn) {
    const choice = this.active()
    const { account, session } = this.session(choice.account)
    const unseen = this.database.messages.unseenBy(account.id)
    const memory = this.memory.forTurn(this.database.state.get(`session.${account.id}`))
    const imagePaths = turn.images?.map((image) => image.path)
    const message = this.database.messages.insert({
      text: turn.text,
      ...(turn.routine ? { routine: turn.routine } : {}),
      ...(turn.trigger ? { trigger: turn.trigger } : {}),
      ...(imagePaths?.length ? { images: imagePaths } : {}),
      role: "user",
      provider: account.provider,
      account: account.id,
    })
    const promptText = message.trigger ? framed(message) : expandSkills(framed(message), discoverSkills(account))
    const running: RunningTurn = { session, started: { type: "started", message }, reply: "", work: new Map(), asking: new Map() }
    this.running = running
    this.publisher.publish("event", running.started)
    this.idle = this.run({
      ...choice,
      provider: account.provider,
      text: [clock(new Date()), memory.document, withTranscript(unseen, promptText)].filter(Boolean).join("\n\n"),
      ...(turn.images?.length ? { images: turn.images } : {}),
      memory,
      origin: message,
    }, running)

    return { message, finished: this.idle }
  }

  /** Streams the turn's text and work to every Renderer, keeping what one that connects later replays. */
  private listener(running: RunningTurn): TurnListener {
    const place = (update: WorkUpdate) => {
      const entry = { ...update, at: running.work.get(update.id)?.at ?? running.reply.length }
      running.work.set(entry.id, entry)
      this.publisher.publish("event", { type: "work", entry })
    }

    return {
      delta: (text) => {
        running.reply += text
        this.publisher.publish("event", { type: "delta", text })
      },
      work: place,
      ask: (id, questions) => {
        const asked = Promise.withResolvers<QuestionAnswers | undefined>()
        place({ id, kind: "question", status: "running", questions })
        running.asking.set(id, (answers) => {
          running.asking.delete(id)
          place({ id, kind: "question", status: "completed", questions, ...(answers ? { answers } : {}) })
          asked.resolve(answers)
        })

        return asked.promise
      },
    }
  }

  private async run(turn: ProviderChoice & Pick<ConversationMessage, "provider"> & { text: string; images?: TurnImage[]; memory: Pick<ReturnType<Memory["forTurn"]>, "read">; origin: Pick<ConversationMessage, "routine" | "trigger"> }, running: RunningTurn): Promise<TurnOutcome> {
    const result = await this.observability.span({ name: "provider.turn", attributes: { provider: turn.provider } }, () => running.session.turn(turn, this.listener(running)))
      .catch((error: unknown): TurnResult => ({ outcome: "failed", error: errorMessage(error) }))

    for (const close of running.asking.values()) {
      close()
    }

    this.running = undefined
    this.closeWhenIdle(turn.account, turn.provider)
    const thread = this.database.state.get(`session.${turn.account}`)

    // A failed turn may never have reached the provider, so its session reads the memory again on the next turn.
    if (thread && result.outcome !== "failed") {
      turn.memory.read(thread)
    }

    const reply = running.reply.trim()
    // Trimming the start moves the text the work points into.
    const trimmedStart = running.reply.length - running.reply.trimStart().length
    const settled = result.outcome === "completed" ? "completed" : "failed"
    const work = Array.from(running.work.values(), (entry) => ({ ...entry, status: entry.status === "running" ? settled : entry.status, at: Math.min(Math.max(0, entry.at - trimmedStart), reply.length) }))
    const message = reply || work.length > 0 ? this.database.messages.insert({ role: "assistant", text: reply, provider: turn.provider, account: turn.account, ...(work.length > 0 ? { work } : {}) }) : undefined

    this.publisher.publish("event", { type: "finished", outcome: result.outcome, ...(message ? { message } : {}), ...(result.error ? { error: result.error } : {}) })

    this.onTurnEnd({ routine: turn.origin.routine, trigger: turn.origin.trigger, outcome: result.outcome, ...(reply ? { reply } : {}), ...(result.error ? { error: result.error } : {}) })

    return result.outcome
  }
}
