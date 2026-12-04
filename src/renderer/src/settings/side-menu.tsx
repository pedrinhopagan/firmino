import { ArrowLeftIcon, Bars3Icon, ChevronRightIcon, RectangleStackIcon, XMarkIcon } from "@heroicons/react/16/solid"
import { useStore } from "@tanstack/react-store"
import { type ComponentType, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { appointmentStore } from "../appointments/appointment-events"
import type { EngineClient } from "../engine-client"
import { IconButton } from "../ui/icon-button"
import { Sheet } from "../ui/sheet"
import { AppointmentPage } from "./appointment-page"
import { type AppointmentScreen, type MenuScreen, MenuNavigationContext, menuRequest } from "./menu-navigation"
import { type SettingsPage, settingsPages } from "./settings"

/** The menu's lists: the root one, and Gerenciamento inside it. Every other screen is a settings page or a Compromisso. */
const lists = {
  menu: { label: "Menu", icon: Bars3Icon, items: ["management", "refine", "connections", "providers", "appearance"] },
  management: { label: "Gerenciamento", description: "Memória, compromissos, rotinas e gatilhos", icon: RectangleStackIcon, items: ["memory", "appointments", "routines", "schedules", "triggers"] },
} satisfies Record<string, { label: string; description?: string; icon: ComponentType<{ className?: string }>; items: (SettingsPage | "management")[] }>

function appointmentId(screen: AppointmentScreen) {
  return screen.slice("appointment:".length)
}

function isAppointment(screen: MenuScreen): screen is AppointmentScreen {
  return screen.startsWith("appointment:")
}

/**
 * The menu button and the full-height menu it opens over the conversation. The menu is a stack of screens:
 * each item shows its list, settings page or Compromisso in place of the current one, and the arrow goes back one screen, or to the conversation from the root.
 * Only opening and closing the menu animate; moving between its screens does not.
 */
export function SideMenu({ client }: { client: EngineClient }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const current = useRef<HTMLDivElement>(null)
  /** The screens from the root to the one shown, which is the last. */
  const [trail, setTrail] = useState<MenuScreen[]>(["menu"])
  /** The deepest trail visited from the shown screen, which the mouse's forward button walks back into. */
  const visited = useRef<MenuScreen[]>(["menu"])
  const appointments = useStore(appointmentStore, (state) => state.appointments)

  function openOn(screens: MenuScreen[]) {
    visited.current = screens
    flushSync(() => setTrail(screens))
    dialog.current?.showModal()
  }

  // A request can come before the menu mounts, so it is read once here and then on every change; each is cleared once handled.
  useEffect(() => {
    function handle({ trail: requested }: typeof menuRequest.state) {
      if (!requested) {
        return
      }

      menuRequest.setState(() => ({}))
      openOn(requested)
    }

    handle(menuRequest.state)
    const subscription = menuRequest.subscribe(handle)

    return () => subscription.unsubscribe()
  }, [])

  /**
   * The focus moves only after React has swapped the screen, since the clicked item is gone.
   * Opening a screen other than the one visited next drops the screens the forward button could reach.
   */
  function push(screen: MenuScreen) {
    const next = [...trail, screen]

    if (visited.current[trail.length] !== screen) {
      visited.current = next
    }

    flushSync(() => setTrail(next))
    current.current?.querySelector("button")?.focus()
  }

  /** Going back focuses the item that opened the screen left, marked with `data-screen`. */
  function goTo(level: number) {
    const left = trail[level + 1]
    flushSync(() => setTrail(trail.slice(0, level + 1)))
    const opener = current.current?.querySelector<HTMLElement>(`[data-screen="${left}"]`)
    ;(opener ?? current.current?.querySelector("button"))?.focus()
  }

  /** The mouse's back button (3) goes to the previous screen, or to the conversation from the root; its forward button (4) reopens the screen left. */
  function navigateOnMouseButton(event: MouseEvent) {
    const ahead = visited.current[trail.length]

    if (event.button === 4 && ahead) {
      event.preventDefault()
      push(ahead)
      return
    }

    if (event.button !== 3) {
      return
    }

    event.preventDefault()

    if (trail.length === 1) {
      dialog.current?.close()
      return
    }

    goTo(trail.length - 2)
  }

  function title(screen: MenuScreen) {
    if (isAppointment(screen)) {
      const id = appointmentId(screen)

      return appointments?.find((appointment) => appointment.id === id)?.title ?? "Compromisso"
    }

    if (screen === "menu" || screen === "management") {
      return lists[screen].label
    }

    return settingsPages[screen].label
  }

  /** What a list item says beside its arrow: how many Compromissos are pending, so the menu shows them without opening the page. */
  function badge(item: SettingsPage | "management") {
    const pending = appointments?.filter((appointment) => appointment.status === "pending").length ?? 0

    if ((item !== "appointments" && item !== "management") || pending === 0) {
      return undefined
    }

    return pending
  }

  function close() {
    dialog.current?.close()
  }

  function body(screen: MenuScreen) {
    if (screen === "menu" || screen === "management") {
      const { label, items } = lists[screen]

      return (
        <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2" aria-label={label}>
          {items.map((item) => <MenuItem key={item} screen={item} {...(item === "management" ? lists.management : settingsPages[item])} badge={badge(item)} onClick={() => push(item)} />)}
        </nav>
      )
    }

    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-6 px-3 pt-4 pb-6">
          {isAppointment(screen) ? <AppointmentPage client={client} id={appointmentId(screen)} /> : <PageOf screen={screen} client={client} />}
        </div>
      </div>
    )
  }

  return (
    <MenuNavigationContext value={{ push, back: () => goTo(trail.length - 2) }}>
      <IconButton className="[-webkit-app-region:no-drag]" label="Menu" tooltipPlacement="bottom" onClick={() => openOn(["menu"])}>
        <Bars3Icon aria-hidden="true" />
      </IconButton>
      <Sheet ref={dialog} label="Menu" side="left">
        <div ref={current} className="flex size-full" onMouseUp={navigateOnMouseButton}>
          {trail.slice(-1).map((screen) => (
            <MenuScreen key={`${trail.length}:${screen}`} title={title(screen)} parent={trail.length > 1 ? title(trail.at(-2) ?? "menu") : undefined} onBack={trail.length > 1 ? () => goTo(trail.length - 2) : close} onClose={close}>
              {body(screen)}
            </MenuScreen>
          ))}
        </div>
      </Sheet>
    </MenuNavigationContext>
  )
}

function PageOf({ screen, client }: { screen: SettingsPage; client: EngineClient }) {
  const { Page } = settingsPages[screen]

  return <Page client={client} />
}

/** One screen: a bar with the way back, its title and the way out of the menu, over its content. The arrow on the root goes back to the conversation, like the close button. */
function MenuScreen({ title, parent, onBack, onClose, children }: { title: string; parent?: string; onBack: () => void; onClose: () => void; children: ReactNode }) {
  return (
    <section className="flex min-h-0 w-full shrink-0 flex-col" aria-label={title}>
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <IconButton label={parent ? `Voltar para ${parent}` : "Voltar à conversa"} tooltipPlacement="bottom" onClick={onBack}>
          <ArrowLeftIcon aria-hidden="true" />
        </IconButton>
        <h2 className="m-0 min-w-0 flex-1 truncate px-1 text-sm font-medium text-foreground" title={title}>{title}</h2>
        <IconButton label="Fechar o menu" tooltipPlacement="bottom" onClick={onClose}>
          <XMarkIcon aria-hidden="true" />
        </IconButton>
      </div>
      {children}
    </section>
  )
}

function MenuItem({ screen, label, description, icon: Icon, badge, onClick }: { screen: MenuScreen; label: string; description: string; icon: ComponentType<{ className?: string }>; badge?: number | undefined; onClick: () => void }) {
  return (
    <button type="button" data-screen={screen} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left outline-none transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring" onClick={onClick}>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <span className="truncate text-xs text-muted-foreground">{description}</span>
      </span>
      {badge !== undefined && <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-2xs font-medium text-primary-foreground tabular-nums" aria-label={`${badge} pendente${badge === 1 ? "" : "s"}`}>{badge}</span>}
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  )
}
