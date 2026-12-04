import { join } from "node:path"
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron"
import { z } from "zod"
import { parse } from "@src/shared/parse"
import { toastWidth, type WindowPlacement } from "./window-placement"

const toastHeight = z.number().int().min(1).max(2_000)
const appointmentId = z.string().min(1)

export type NoticeKind = "toast" | "refine"

const notices = {
  toast: { width: toastWidth, corner: "top" },
  refine: { width: 320, corner: "bottom" },
} as const

interface NoticeWindowsOptions {
  /** Each window's caption, which the KWin script tells apart from the main window. */
  titles: Record<NoticeKind, string>
  icon: string
  placement: WindowPlacement
  load: (window: BrowserWindow, hash: string) => Promise<void>
  /** Shows the main window on one Compromisso, after a click on its card. */
  onOpenAppointment: (id: string) => void
}

/**
 * The notices outside the app: small windows over every other, the Compromissos' alert at the top right and the prompt refine's at the bottom right.
 * The Renderer fills each with its cards, sizes it to them and closes it when none is left. They show without taking the focus.
 */
export class NoticeWindows {
  private readonly windows = new Map<NoticeKind, BrowserWindow>()

  constructor(private readonly options: NoticeWindowsOptions) {
    ipcMain.handle("toast:resize", (event, height: unknown) => {
      const sender = this.sentBy(event)

      if (!sender) {
        return
      }

      const { window, kind } = sender
      window.setSize(notices[kind].width, parse(toastHeight, height))

      if (!window.isVisible()) {
        window.showInactive()
        options.placement.placeNotice(window, notices[kind].corner)
      }
    })
    ipcMain.handle("toast:close", (event) => this.sentBy(event)?.window.close())
    ipcMain.handle("toast:open-appointment", (event, id: unknown) => {
      if (this.sentBy(event)?.kind === "toast") {
        options.onOpenAppointment(parse(appointmentId, id))
      }
    })
  }

  /** Opens the window, or lets the one already open show the new notice. */
  open(kind: NoticeKind) {
    if (this.windows.has(kind)) {
      return
    }

    const window = new BrowserWindow({
      title: this.options.titles[kind],
      width: notices[kind].width,
      height: 1,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      icon: this.options.icon,
      show: false,
      webPreferences: {
        preload: join(__dirname, "../preload/index.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    this.windows.set(kind, window)
    window.once("closed", () => {
      this.windows.delete(kind)
    })
    window.on("page-title-updated", (event) => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    window.webContents.on("will-navigate", (event) => event.preventDefault())
    this.options.load(window, kind).catch((error: unknown) => {
      console.error(`The ${kind} notice did not load`, error)
      window.destroy()
    })
  }

  /** The notice window that sent this message; the main window shares the preload but must not move it. */
  private sentBy(event: IpcMainInvokeEvent) {
    for (const [kind, window] of this.windows) {
      if (window.webContents === event.sender) {
        return { kind, window }
      }
    }

    return undefined
  }
}
