import { execFile } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import type { NoticeCaptions } from "./window-placement"

const run = promisify(execFile)

/** How many clicks outside the app it takes to hide the main window; the first one only moves the focus away. */
const clicksToHide = 2

/**
 * A Wayland client never sees a click outside its own windows, so a KWin effect counts them: KWin reports every pointer button to effects.
 * A click on any of the app's windows, or the main window taking the focus again, starts the count over.
 * The effect minimizes the main window at the last click; Alt+F shows it again, since showWindow unmaps and maps it.
 */
function effectScript({ resourceClass, toastCaption, refineCaption }: { resourceClass: string } & NoticeCaptions) {
  return `const resourceClass = ${JSON.stringify(resourceClass)}
const notices = ${JSON.stringify([toastCaption, refineCaption])}
const clicksToHide = ${clicksToHide}
let outside = 0

function ofApp(window) {
  return window.windowClass.split(" ").includes(resourceClass)
}

function isMain(window) {
  return ofApp(window) && window.normalWindow && !notices.includes(window.caption) && !window.minimized && !window.deleted
}

/** An effect's window has no frameGeometry, only its own x, y, width and height. */
function contains(window, point) {
  return point.x >= window.x && point.x < window.x + window.width && point.y >= window.y && point.y < window.y + window.height
}

effects.mouseChanged.connect((pos, oldpos, buttons, oldbuttons) => {
  if ((buttons & ~oldbuttons) === 0) {
    return
  }

  const windows = effects.stackingOrder
  const main = windows.find(isMain)

  if (!main || windows.some((window) => ofApp(window) && !window.minimized && !window.deleted && contains(window, pos))) {
    outside = 0

    return
  }

  outside += 1

  if (outside >= clicksToHide) {
    outside = 0
    main.minimized = true
  }
})

effects.windowActivated.connect((window) => {
  if (window && isMain(window)) {
    outside = 0
  }
})
`
}

function effectsCall(method: string, ...args: string[]) {
  return run("dbus-send", ["--session", "--print-reply", "--dest=org.kde.KWin", "/Effects", `org.kde.kwin.Effects.${method}`, ...args])
}

/** Installs and loads the KWin effect that hides the main window after clicks outside it. Off KDE nothing hides it but Alt+F and its close button. */
export class OutsideClicks {
  private effect?: string

  async start(options: { resourceClass: string } & NoticeCaptions) {
    if (process.platform !== "linux" || !process.env.XDG_CURRENT_DESKTOP?.includes("KDE")) {
      return
    }

    // KWin takes an effect's id as written in its metadata, and the folder must carry the same name.
    const effect = `${options.resourceClass.replace(/[^a-z0-9]/gi, "")}outsideclicks`
    const directory = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "kwin", "effects", effect)
    await mkdir(join(directory, "contents", "code"), { recursive: true })
    await writeFile(join(directory, "metadata.json"), JSON.stringify({
      KPackageStructure: "KWin/Effect",
      KPlugin: { Id: effect, Name: `${options.toastCaption.split(":")[0]}: cliques fora`, Description: "Esconde a janela depois de cliques fora dela.", Category: "Tools", EnabledByDefault: false, License: "MIT" },
      "X-Plasma-API": "javascript",
    }, null, 2))
    await writeFile(join(directory, "contents", "code", "main.js"), effectScript(options))
    // An effect loaded before keeps running the old script until it is loaded again.
    await effectsCall("unloadEffect", `string:${effect}`)
    await this.load(effect)
    this.effect = effect
  }

  /** KWin drops loaded effects when it restarts; a window that stays open after clicks outside is not worth failing an open over. */
  async ensureLoaded() {
    if (!this.effect) {
      return
    }

    const effect = this.effect
    await effectsCall("isEffectLoaded", `string:${effect}`).then(async ({ stdout }) => {
      if (!stdout.includes("boolean true")) {
        await this.load(effect)
      }
    }).catch((error: unknown) => {
      console.warn("KWin outside-clicks effect not reloaded.", error instanceof Error ? error.message : error)
    })
  }

  private async load(effect: string) {
    const { stdout } = await effectsCall("loadEffect", `string:${effect}`)

    if (!stdout.includes("boolean true")) {
      throw new Error(`KWin did not load the outside-clicks effect: ${stdout.trim()}`)
    }
  }

  async stop() {
    if (this.effect) {
      await effectsCall("unloadEffect", `string:${this.effect}`)
    }
  }
}
