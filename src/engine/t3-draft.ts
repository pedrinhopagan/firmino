const t3DebuggingPort = 9252

const unreachable = `Não consegui falar com o T3 Code. Abra-o com --remote-debugging-port=${t3DebuggingPort}.`

export interface T3Draft {
  page: string
  draftKey: string
  prompt: string
  start: number
  end: number
}

interface DebugTarget {
  type: string
  url: string
  webSocketDebuggerUrl: string
}

async function run(command: string[], input?: string) {
  const child = Bun.spawn(command, { stdin: input === undefined ? "ignore" : new Blob([input]), stdout: "ignore", stderr: "ignore" })

  return await child.exited === 0
}

export async function selectedText() {
  const child = Bun.spawn(["wl-paste", "--primary", "--no-newline", "--type", "text"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
  const text = await new Response(child.stdout).text()

  if (await child.exited !== 0) {
    return ""
  }

  return text
}

export async function copyText(text: string) {
  if (!await run(["wl-copy", "--type", "text/plain;charset=utf-8"], text)) {
    throw new Error("Não consegui escrever na área de transferência.")
  }
}

async function evaluate<Result>(page: string, script: string): Promise<Result> {
  const socket = new WebSocket(page)

  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true })
      socket.addEventListener("error", () => reject(new Error(unreachable)), { once: true })
    })
    const reply = new Promise<{ result?: { result?: { value?: Result }; exceptionDetails?: { exception?: { description?: string } } } }>((resolve) => {
      socket.addEventListener("message", (event) => resolve(JSON.parse(String(event.data))), { once: true })
    })
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: script, awaitPromise: true, returnByValue: true } }))
    const { result } = await reply

    if (result?.exceptionDetails) {
      throw new Error(`O T3 Code recusou o pedido: ${result.exceptionDetails.exception?.description ?? "erro desconhecido"}`)
    }

    return result?.result?.value as Result
  } finally {
    socket.close()
  }
}

async function appPages() {
  const response = await fetch(`http://127.0.0.1:${t3DebuggingPort}/json/list`).catch(() => undefined)

  if (!response?.ok) {
    return []
  }

  const targets = await response.json() as DebugTarget[]

  return targets.filter((target) => target.type === "page" && target.url.startsWith("t3code://app")).map((target) => target.webSocketDebuggerUrl)
}

const readFocusedComposer = `(() => {
  if (!document.hasFocus()) return null
  const editor = document.activeElement?.closest('[data-testid="composer-editor"]')
  if (!editor) return "outside"
  let node = editor
  let key
  while (node && !(key = Object.keys(node).find((name) => name.startsWith("__reactFiber")))) node = node.parentElement
  let fiber = node?.[key]
  while (fiber && !fiber.memoizedProps?.editorRef) fiber = fiber.return
  const props = fiber?.memoizedProps
  const range = props?.editorRef.current?.readSelectionRange()
  if (typeof props?.draftKey !== "string" || typeof props.value !== "string" || !range) return "unknown"
  return { draftKey: props.draftKey, prompt: props.value, start: range.start, end: range.end }
})()`

export async function focusedDraft(): Promise<T3Draft | null> {
  for (const page of await appPages()) {
    const found = await evaluate<Omit<T3Draft, "page"> | "outside" | "unknown" | null>(page, readFocusedComposer)

    if (found === "unknown") {
      throw new Error("Não reconheci o campo de prompt desta versão do T3 Code.")
    }

    if (found === "outside") {
      throw new Error("Coloque o cursor no campo de prompt do T3 Code antes do Alt+R.")
    }

    if (found) {
      return { page, ...found }
    }
  }

  return null
}

function replaceInDraft({ draftKey, prompt, start, end }: T3Draft, text: string) {
  return `(async (target) => {
    const sources = [...document.querySelectorAll('script[type=module][src], link[rel=modulepreload]')].map((element) => element.src || element.href).filter((url) => url.startsWith(location.origin))
    for (const url of sources) {
      const store = Object.values(await import(url)).find((value) => typeof value?.getState?.().getComposerDraft === "function")
      if (!store) continue
      const { getComposerDraft, setPrompt } = store.getState()
      const current = getComposerDraft(target.draftKey)?.prompt ?? ""
      if (!current.startsWith(target.prompt.slice(0, target.end))) return "changed"
      setPrompt(target.draftKey, target.prompt.slice(0, target.start) + target.text + current.slice(target.end))
      return "written"
    }
    return "unknown"
  })(${JSON.stringify({ draftKey, prompt, start, end, text })})`
}

export async function writeDraft(draft: T3Draft, text: string) {
  const outcome = await evaluate<"written" | "changed" | "unknown">(draft.page, replaceInDraft(draft, text))

  if (outcome === "unknown") {
    throw new Error("Não reconheci os rascunhos desta versão do T3 Code.")
  }

  return outcome === "written"
}
