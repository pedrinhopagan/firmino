import { BoltIcon, ClockIcon, PhotoIcon } from "@heroicons/react/16/solid"
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"
import { useStore } from "@tanstack/react-store"
import { type ChangeEvent, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, startTransition, useEffect, useId, useRef, useState } from "react"
import type { ConversationMessage, MessageImageUpload } from "@src/shared/conversation"
import type { SkillSummary } from "@src/shared/skill"
import type { EngineClient } from "../engine-client"
import { Button } from "../ui/button"
import { IconButton } from "../ui/icon-button"
import { ComposerImages, extractImageFiles, messageImageAccept, useDraftImages } from "./chat-attachments"
import { clipboardMarkdown } from "./chat-clipboard"
import { ChatImage, ChatImageClient } from "./chat-image"
import { chatQueries } from "./chat-queries"
import { chatStore } from "./chat-store"
import { ProviderPicker } from "./provider-picker"
import { QuestionPanel, useOpenQuestion, useQuestion } from "./question-panel"
import { applySkill, chatSlash, filterSkills, SkillMenu, SkillText } from "./skill-menu"
import { LiveTurn, SettledTurn } from "./turn"

const columnClassName = "mx-auto w-full max-w-184 px-3"
const actionClassName = "grid size-8 shrink-0 place-items-center rounded-md shadow-xs outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 disabled:shadow-none"

function useFileDrop(onFiles: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)

  function hasFiles(event: DragEvent) {
    return event.dataTransfer.types.includes("Files")
  }

  function onDragEnter(event: DragEvent) {
    if (!hasFiles(event)) {
      return
    }

    event.preventDefault()
    depth.current += 1
    setDragging(true)
  }

  function onDragOver(event: DragEvent) {
    if (!hasFiles(event)) {
      return
    }

    event.preventDefault()
  }

  function onDragLeave(event: DragEvent) {
    if (!hasFiles(event)) {
      return
    }

    depth.current = Math.max(0, depth.current - 1)

    if (depth.current === 0) {
      setDragging(false)
    }
  }

  function onDrop(event: DragEvent) {
    if (!hasFiles(event)) {
      return
    }

    event.preventDefault()
    depth.current = 0
    setDragging(false)
    const files = extractImageFiles(event.dataTransfer)

    if (files.length > 0) {
      onFiles(files)
    }
  }

  return { dragging, handlers: { onDragEnter, onDragOver, onDragLeave, onDrop } }
}

export function Chat({ client }: { client: EngineClient }) {
  const attachments = useDraftImages()
  const drop = useFileDrop((files) => void attachments.add(files))

  return (
    <ChatImageClient value={client}>
      <div className="flex min-h-0 w-full flex-1 flex-col pb-3" {...drop.handlers}>
        <Messages client={client} />
        <div className={columnClassName}>
          <Composer client={client} attachments={attachments} dragging={drop.dragging} />
        </div>
      </div>
    </ChatImageClient>
  )
}

/** Messages mounted when the list opens; older cached ones mount `revealStep` at a time as the reader nears the top. */
const initialMessageLimit = 12
const revealStep = 30
const revealDistance = 600

function Messages({ client }: { client: EngineClient }) {
  const messages = useInfiniteQuery(chatQueries.messages(client))
  const skills = useQuery(chatQueries.skills(client))
  const [shown, setShown] = useState(initialMessageLimit)
  const cached = messages.data?.pages.toReversed().flatMap((page) => page.messages) ?? []
  const hidden = Math.max(0, cached.length - shown)
  const empty = messages.isSuccess && cached.length === 0
  const knownSkills = new Set((skills.data ?? []).map((skill) => skill.name.toLowerCase()))

  /** The list is column-reversed, so `scrollTop` counts up from the end and the top sits at `clientHeight - scrollHeight`. */
  function revealNearTop(viewport: HTMLElement) {
    if (hidden === 0 || viewport.scrollHeight - viewport.clientHeight + viewport.scrollTop > revealDistance) {
      return
    }

    startTransition(() => setShown((count) => count + revealStep))
  }

  /** Checks again after every render, so a short list that cannot scroll still fills up with cached messages. */
  function observeContent(content: HTMLDivElement | null) {
    const viewport = content?.parentElement

    if (!content || !viewport) {
      return
    }

    const observer = new ResizeObserver(() => revealNearTop(viewport))
    observer.observe(content)

    return () => observer.disconnect()
  }

  async function showEarlier() {
    await messages.fetchNextPage()
    setShown((count) => count + revealStep)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto" onScroll={(event) => revealNearTop(event.currentTarget)}>
      <div ref={observeContent} className={`${columnClassName} flex grow flex-col justify-end gap-4 pt-4 pb-4`}>
        {hidden === 0 && messages.hasNextPage && (
          <Button className="self-center" variant="ghost" disabled={messages.isFetchingNextPage} onClick={() => void showEarlier()}>
            {messages.isFetchingNextPage ? "Carregando…" : "Mostrar anteriores"}
          </Button>
        )}
        {messages.error && <p className="my-auto max-w-64 self-center text-center text-xs text-destructive-foreground" role="alert">Não foi possível carregar a conversa: {messages.error.message}</p>}
        {empty && <p className="my-auto max-w-64 self-center text-center text-xs text-muted-foreground">Peça algo ao Firmino. As Rotinas e os Gatilhos também respondem aqui.</p>}
        {cached.slice(hidden).map((message, index, shown) => <Message key={message.id} message={message} previous={shown[index - 1]} knownSkills={knownSkills} />)}
        <LiveTurn />
      </div>
    </div>
  )
}

const userBubbleClassName = "m-0 max-w-[80%] self-end rounded-lg px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"

function UserMessage({ message, knownSkills }: { message: ConversationMessage; knownSkills: ReadonlySet<string> }) {
  const images = message.images ?? []

  if (images.length === 0) {
    return <p className={`${userBubbleClassName} bg-message text-message-foreground`}><SkillText text={message.text} knownSkills={knownSkills} /></p>
  }

  const imageClassName = images.length === 1 ? "max-h-56 max-w-full rounded-lg border object-contain" : "size-28 rounded-lg border object-cover"

  return (
    <div className="flex max-w-[80%] flex-col items-end gap-1.5 self-end">
      <div className="flex flex-wrap justify-end gap-1.5">
        {images.map((path, index) => <ChatImage key={`${path}-${index}`} src={path} alt={`Imagem ${index + 1}`} className={imageClassName} />)}
      </div>
      {message.text && <p className={`${userBubbleClassName} max-w-full bg-message text-message-foreground`}><SkillText text={message.text} knownSkills={knownSkills} /></p>}
    </div>
  )
}

function Message({ message, previous, knownSkills }: { message: ConversationMessage; previous?: ConversationMessage; knownSkills: ReadonlySet<string> }) {
  if (message.routine || message.trigger) {
    const Icon = message.routine ? ClockIcon : BoltIcon

    return (
      <div className="flex max-w-[80%] flex-col items-end gap-1 self-end">
        <p className="m-0 flex items-center gap-1 text-2xs text-muted-foreground">
          <Icon className="size-3" aria-hidden="true" />
          <span>{message.routine ? "Rotina" : "Gatilho"}</span>
          <span className="text-foreground">{message.routine ?? message.trigger}</span>
        </p>
        <p className={`${userBubbleClassName} max-w-full border text-muted-foreground`}>{message.text}</p>
      </div>
    )
  }

  if (message.role === "user") {
    return <UserMessage message={message} knownSkills={knownSkills} />
  }

  return <SettledTurn message={message} {...(previous?.role === "user" ? { startedAt: previous.createdAt } : {})} />
}

/** Focuses the message each time the window shows, so Alt+K opens it ready to type. */
function useFocusWhenShown() {
  const field = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    function focusWhenShown() {
      if (!document.hidden) {
        field.current?.focus()
      }
    }

    document.addEventListener("visibilitychange", focusWhenShown)

    return () => document.removeEventListener("visibilitychange", focusWhenShown)
  }, [])

  return field
}

function useSkillPicker({ client, text, caret, enabled, onApply }: {
  client: EngineClient
  text: string
  caret: number
  enabled: boolean
  onApply: (next: { text: string; caret: number }) => void
}) {
  const [highlighted, setHighlighted] = useState(0)
  const [dismissedText, setDismissedText] = useState<string | null>(null)
  const slash = enabled ? chatSlash(text, caret) : null
  const query = useQuery({ ...chatQueries.skills(client), enabled: !!slash })
  const matches = slash ? filterSkills(query.data ?? [], slash.word) : []
  const open = !!slash && dismissedText !== text
  const active = Math.min(highlighted, Math.max(0, matches.length - 1))

  function reset() {
    setHighlighted(0)
    setDismissedText(null)
  }

  function pick(skill: SkillSummary) {
    if (!slash) {
      return
    }

    onApply(applySkill(text, slash, skill.name))
    reset()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open) {
      return false
    }

    if (event.key === "Escape") {
      event.preventDefault()
      setDismissedText(text)

      return true
    }

    if (matches.length === 0) {
      return false
    }

    if (event.key === "ArrowDown") {
      event.preventDefault()
      setHighlighted((active + 1) % matches.length)

      return true
    }

    if (event.key === "ArrowUp") {
      event.preventDefault()
      setHighlighted((active - 1 + matches.length) % matches.length)

      return true
    }

    if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
      const selected = matches[active]

      if (selected) {
        event.preventDefault()
        pick(selected)

        return true
      }
    }

    return false
  }

  return { open, matches, active, pending: query.isPending, error: query.error, setHighlighted, pick, reset, handleKeyDown }
}

function ComposerErrors({ sendError, askingError, attachmentError }: { sendError: Error | null; askingError: Error | null; attachmentError?: string }) {
  return (
    <>
      {sendError && <p className="m-0 px-1 text-xs text-destructive-foreground" role="alert">Não foi possível enviar: {sendError.message}</p>}
      {askingError && <p className="m-0 px-1 text-xs text-destructive-foreground" role="alert">Não foi possível responder: {askingError.message}</p>}
      {attachmentError && <p className="m-0 px-1 text-xs text-destructive-foreground" role="alert">{attachmentError}</p>}
    </>
  )
}

function ComposerActions({ client, asking, running, busy, canSend, interrupting, onAttach, onInterrupt }: {
  client: EngineClient
  asking: boolean
  running: boolean
  busy: boolean
  canSend: boolean
  interrupting: boolean
  onAttach: (files: FileList | null) => void
  onInterrupt: () => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    onAttach(event.target.files)
    event.target.value = ""
  }

  return (
    <div className="flex items-center gap-1.5 px-1.5 pb-1.5">
      <ProviderPicker client={client} />
      {!asking && (
        <>
          <input ref={fileInput} className="hidden" type="file" accept={messageImageAccept} multiple tabIndex={-1} onChange={handleFileChange} />
          <IconButton label="Anexar imagem" onClick={() => fileInput.current?.click()}>
            <PhotoIcon aria-hidden="true" />
          </IconButton>
        </>
      )}
      {running && (
        <button type="button" className={`${actionClassName} bg-destructive/90 text-white hover:bg-destructive`} aria-label="Parar" disabled={interrupting} onClick={onInterrupt}>
          <svg className="size-3" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1.5" /></svg>
        </button>
      )}
      {(!running || asking) && (
        <button type="submit" className={`${actionClassName} bg-primary text-primary-foreground hover:bg-primary-hover`} aria-label={asking ? "Responder" : "Enviar"} disabled={busy || !canSend}>
          <svg className="size-3.5" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      )}
    </div>
  )
}

function Composer({ client, attachments, dragging }: { client: EngineClient; attachments: ReturnType<typeof useDraftImages>; dragging: boolean }) {
  const field = useFocusWhenShown()
  const pendingCaret = useRef<number | null>(null)
  const menuId = `skills-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`
  const [text, setText] = useState("")
  const [caret, setCaret] = useState(0)
  const running = useStore(chatStore, (state) => state.turn !== undefined)
  const asking = useQuestion(useOpenQuestion(), client)
  const send = useMutation({
    mutationFn: (input: { text: string; images?: MessageImageUpload[] }) => client.conversation.send(input),
    onSuccess: () => {
      setText("")
      setCaret(0)
      attachments.clear()
    },
  })
  const interrupt = useMutation({ mutationFn: () => client.conversation.interrupt() })
  const skillPicker = useSkillPicker({
    client,
    text,
    caret,
    enabled: !asking.question,
    onApply(next) {
      pendingCaret.current = next.caret
      setText(next.text)
      setCaret(next.caret)
    },
  })

  useEffect(() => {
    if (pendingCaret.current === null || !field.current) {
      return
    }

    const offset = pendingCaret.current
    pendingCaret.current = null
    field.current.focus()
    field.current.setSelectionRange(offset, offset)
  }, [text, field])

  const isAsking = !!asking.question
  const canSend = isAsking ? asking.ready(text) : text.trim().length > 0 || attachments.images.length > 0

  function submit(event?: FormEvent) {
    event?.preventDefault()

    if (isAsking) {
      if (asking.submit(text)) {
        setText("")
        setCaret(0)
      }

      return
    }

    if (running || send.isPending || !canSend) {
      return
    }

    const images = attachments.images.map(({ mimeType, data }) => ({ mimeType, data }))
    send.mutate({ text, ...(images.length > 0 ? { images } : {}) })
  }

  function handleChange(event: ChangeEvent<HTMLTextAreaElement>) {
    setText(event.target.value)
    setCaret(event.target.selectionStart)
    skillPicker.reset()
  }

  function syncCaret(target: HTMLTextAreaElement) {
    setCaret(target.selectionStart)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || skillPicker.handleKeyDown(event)) {
      return
    }

    if (event.key === "Enter" && !event.shiftKey) {
      submit(event)
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = isAsking ? [] : extractImageFiles(event.clipboardData)

    if (files.length > 0) {
      event.preventDefault()
      void attachments.add(files)

      return
    }

    const markdown = clipboardMarkdown(event.clipboardData)

    if (markdown) {
      event.preventDefault()
      document.execCommand("insertText", false, markdown)
    }
  }

  const activeOptionId = skillPicker.open && skillPicker.matches.length > 0 ? `${menuId}-${skillPicker.active}` : undefined
  const composerTone = dragging ? "border-ring bg-accent/20" : "bg-surface-raised focus-within:border-input"

  return (
    <form className="relative flex flex-col gap-2" onSubmit={submit}>
      {skillPicker.open && (
        <SkillMenu
          id={menuId}
          skills={skillPicker.matches}
          highlighted={skillPicker.active}
          pending={skillPicker.pending}
          error={skillPicker.error}
          onHighlight={skillPicker.setHighlighted}
          onPick={skillPicker.pick}
        />
      )}
      <ComposerErrors sendError={send.error} askingError={asking.error} attachmentError={attachments.error} />
      <div className={`flex flex-col overflow-hidden rounded-xl border shadow-composer transition-colors duration-150 ${composerTone}`}>
        <QuestionPanel asking={asking} />
        {!isAsking && <ComposerImages images={attachments.images} onRemove={attachments.remove} />}
        <textarea
          ref={field}
          autoFocus
          className="max-h-40 min-h-10 resize-none bg-transparent px-3 pt-3 pb-1 text-sm leading-relaxed text-foreground outline-none [field-sizing:content] placeholder:text-placeholder"
          rows={1}
          placeholder={isAsking ? "Ou escreva outra resposta" : "Escreva para o Firmino"}
          aria-label={isAsking ? "Outra resposta" : "Mensagem"}
          aria-expanded={skillPicker.open}
          aria-controls={skillPicker.open ? menuId : undefined}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          value={text}
          onChange={handleChange}
          onClick={(event) => syncCaret(event.currentTarget)}
          onSelect={(event) => syncCaret(event.currentTarget)}
          onKeyUp={(event) => syncCaret(event.currentTarget)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
        <ComposerActions
          client={client}
          asking={isAsking}
          running={running}
          busy={isAsking ? asking.busy : send.isPending}
          canSend={canSend}
          interrupting={interrupt.isPending}
          onAttach={(files) => void attachments.add(files ?? [])}
          onInterrupt={() => interrupt.mutate()}
        />
      </div>
    </form>
  )
}
