import { GlobeAltIcon, XMarkIcon } from "@heroicons/react/16/solid"
import { useStore } from "@tanstack/react-store"
import { useEffect } from "react"
import firminoMark from "@resources/icon.svg"
import { PinnedAppointments } from "./appointments/appointment-card"
import { browserStore } from "./browser/browser-events"
import { BrowserPanel } from "./browser/browser-panel"
import { Chat } from "./chat/chat"
import type { EngineClient } from "./engine-client"
import { SideMenu } from "./settings/side-menu"
import { IconButton } from "./ui/icon-button"

/** The window always opens on the conversation: every menu and confirmation closes when it hides. */
function closeDialogsWhenHidden() {
  if (!document.hidden) {
    return
  }

  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.close()
  }
}

/** Escape hides the window from the conversation, as Alt+F does; inside a menu, dialog or popover it only closes that. */
function hideOnEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], :popover-open:not([role=tooltip])")) {
    return
  }

  void window.desktop.hideWindow()
}

export function App({ client }: { client: EngineClient }) {
  const browserPage = useStore(browserStore, (state) => state.page)
  const shown = browserPage?.control === "user"

  useEffect(() => {
    document.addEventListener("visibilitychange", closeDialogsWhenHidden)
    document.addEventListener("keydown", hideOnEscape)

    return () => {
      document.removeEventListener("visibilitychange", closeDialogsWhenHidden)
      document.removeEventListener("keydown", hideOnEscape)
    }
  }, [])

  return (
    <main className="flex h-dvh w-full overflow-hidden rounded-shell border bg-background text-foreground">
      {shown && <BrowserPanel page={browserPage} />}
      <div className={`flex min-h-0 flex-col ${shown ? "w-[399px] shrink-0 border-l" : "min-w-0 flex-1"}`}>
        <header className="flex h-12 shrink-0 items-center gap-1 border-b px-2 [-webkit-app-region:drag]">
          <SideMenu client={client} />
          <img className="mr-1 size-5 shrink-0" src={firminoMark} alt="" />
          <h1 className="m-0 flex-1 text-sm font-medium">Firmino</h1>
          {browserPage && !shown && (
            <IconButton className="[-webkit-app-region:no-drag]" label="Ver a página do Firmino" tooltipPlacement="bottom" onClick={() => void window.desktop.showBrowser()}>
              <GlobeAltIcon aria-hidden="true" />
            </IconButton>
          )}
          <IconButton className="[-webkit-app-region:no-drag]" label="Fechar" tooltipPlacement="bottom" onClick={() => void window.desktop.hideWindow()}>
            <XMarkIcon aria-hidden="true" />
          </IconButton>
        </header>
        <PinnedAppointments client={client} />
        <Chat client={client} />
      </div>
    </main>
  )
}
