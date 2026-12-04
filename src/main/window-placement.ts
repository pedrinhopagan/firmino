import { execFile } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { type BrowserWindow, screen } from "electron"

const run = promisify(execFile)
const margin = 12

export const compactSize = { width: 400, height: 640 }
export const wideSize = { width: 1200, height: compactSize.height }
export const toastWidth = compactSize.width

export interface NoticeCaptions {
  /** The Compromissos' alert, at the top right. */
  toastCaption: string
  /** The prompt refine's notice, at the bottom right. */
  refineCaption: string
}

/** The main window and the refine's notice sit at the bottom right of the screen under the cursor; the Compromissos' alert at the top right. The two notices stay over every other window. */
function kwinScript({ resourceClass, toastCaption, refineCaption }: { resourceClass: string } & NoticeCaptions) {
  return `const resourceClass = ${JSON.stringify(resourceClass)}
const toastCaption = ${JSON.stringify(toastCaption)}
const notices = ${JSON.stringify([toastCaption, refineCaption])}
const margin = ${margin}

function place(window, output) {
  const area = workspace.clientArea(KWin.MaximizeArea, output, workspace.currentDesktop)
  const current = window.frameGeometry
  const width = Math.min(current.width, area.width - 2 * margin)
  const height = Math.min(current.height, area.height - 2 * margin)
  const x = area.x + area.width - width - margin
  const y = window.caption === toastCaption ? area.y + margin : area.y + area.height - height - margin

  if (current.x !== x || current.y !== y || current.width !== width || current.height !== height) {
    window.frameGeometry = { x, y, width, height }
  }
}

/** The last window active other than a notice, which gets the focus back when a notice opens. */
let lastActive = workspace.activeWindow

workspace.windowActivated.connect((window) => {
  if (window && !notices.includes(window.caption)) {
    lastActive = window
  }
})

/** KWin activates a new window, so an opening notice would take the focus from what the user types in; this gives it back once. */
function keepFocus(window) {
  function giveBack() {
    if (lastActive) {
      workspace.activeWindow = lastActive
    }
  }

  if (workspace.activeWindow === window) {
    giveBack()

    return
  }

  function onActivated(active) {
    workspace.windowActivated.disconnect(onActivated)

    if (active === window) {
      giveBack()
    }
  }

  workspace.windowActivated.connect(onActivated)
}

function anchor(window) {
  if (window.resourceClass !== resourceClass || !window.normalWindow) {
    return
  }

  place(window, workspace.screenAt(workspace.cursorPos))

  if (notices.includes(window.caption)) {
    window.keepAbove = true
    window.skipTaskbar = true
    window.skipSwitcher = true
    window.skipPager = true
    keepFocus(window)
  } else {
    workspace.activeWindow = window
  }

  window.frameGeometryChanged.connect((old) => {
    if (!window.resize && (old.width !== window.frameGeometry.width || old.height !== window.frameGeometry.height)) {
      place(window, window.output)
    }
  })
}

workspace.windowList().forEach(anchor)
workspace.windowAdded.connect(anchor)
`
}

function kwinCall(method: string, ...args: string[]) {
  return run("dbus-send", ["--session", "--print-reply", "--dest=org.kde.KWin", "/Scripting", `org.kde.kwin.Scripting.${method}`, ...args])
}

export class WindowPlacement {
  private kwinScript?: { file: string; plugin: string }

  async start(options: { resourceClass: string; directory: string } & NoticeCaptions) {
    if (process.platform !== "linux" || !process.env.XDG_CURRENT_DESKTOP?.includes("KDE")) {
      return
    }

    const plugin = `${options.resourceClass}-placement`
    const file = join(options.directory, "kwin-placement.js")
    await writeFile(file, kwinScript(options))
    await kwinCall("unloadScript", `string:${plugin}`)
    await this.load({ file, plugin })
    this.kwinScript = { file, plugin }
  }

  /** KWin can drop the script while the app runs, and a window opened without it lands wherever KWin chooses; a window in the wrong place is not worth failing an open over. */
  async ensureLoaded() {
    if (!this.kwinScript) {
      return
    }

    await this.reload(this.kwinScript).catch((error: unknown) => {
      console.warn("KWin placement not reloaded.", error instanceof Error ? error.message : error)
    })
  }

  private async reload(script: { file: string; plugin: string }) {
    const { stdout } = await kwinCall("isScriptLoaded", `string:${script.plugin}`)

    if (!stdout.includes("boolean true")) {
      await this.load(script)
    }
  }

  private async load({ file, plugin }: { file: string; plugin: string }) {
    const { stdout } = await kwinCall("loadScript", `string:${file}`, `string:${plugin}`)
    const id = /int32 (-?\d+)/.exec(stdout)?.[1]

    if (!id || id === "-1") {
      throw new Error(`KWin did not load the placement script: ${stdout.trim()}`)
    }

    // KWin reuses script ids after an unload, so `/Scripting/Script<id>.run` can start another script; `start()` runs every loaded one, and the script anchors a window that already exists.
    await kwinCall("start")
  }

  async stop() {
    if (this.kwinScript) {
      await kwinCall("unloadScript", `string:${this.kwinScript.plugin}`)
    }
  }

  place(window: BrowserWindow) {
    const [width = compactSize.width, height = compactSize.height] = window.getSize()
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    window.setBounds({ x: area.x + area.width - width - margin, y: area.y + area.height - height - margin, width, height })
  }

  /** Where the compositor lets a window place itself, as on X11; on KDE the script places it. */
  placeNotice(window: BrowserWindow, corner: "top" | "bottom") {
    const [width = toastWidth, height = 1] = window.getSize()
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const y = corner === "top" ? area.y + margin : area.y + area.height - height - margin
    window.setBounds({ x: area.x + area.width - width - margin, y, width, height })
  }

  resize(window: BrowserWindow, size: { width: number; height: number }) {
    const bounds = window.getBounds()

    if (bounds.width === size.width && bounds.height === size.height) {
      return
    }

    window.setBounds({ x: bounds.x + bounds.width - size.width, y: bounds.y + bounds.height - size.height, ...size })
  }
}
