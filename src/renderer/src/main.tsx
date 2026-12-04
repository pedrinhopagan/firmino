import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import React from "react"
import ReactDOM from "react-dom/client"
import { App } from "./app"
import { subscribeAppointmentEvents } from "./appointments/appointment-events"
import { AppointmentToast } from "./appointments/appointment-toast"
import { subscribeBrowserEvents } from "./browser/browser-events"
import { subscribeChatEvents } from "./chat/chat-events"
import { subscribeGoogleEvents } from "./connections/google-events"
import { subscribeWhatsappEvents } from "./connections/whatsapp-events"
import { createEngineClient } from "./engine-client"
import { RefineToast } from "./refine/refine-card"
import { subscribeRefineEvents } from "./refine/refine-events"
import { openAppointment } from "./settings/menu-navigation"
import { startTheme } from "./theme/theme"
import "./styles.css"

const root = document.getElementById("root")

if (!root) {
  throw new Error("Renderer root is missing")
}

/** Main opens the notice windows on the same page: the Compromissos' alert with this hash, the prompt refine's with `#refine`. */
const toast = location.hash === "#toast"
const refine = location.hash === "#refine"

// Before any await: Main can ask for a Compromisso as soon as a new window loads.
if (!toast && !refine) {
  window.desktop.onOpenAppointment(openAppointment)
}

startTheme()

const client = createEngineClient(await window.desktop.getEngineConnection())
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } })

if (refine) {
  subscribeRefineEvents(client)
} else {
  subscribeAppointmentEvents(client)
}

if (!toast && !refine) {
  subscribeChatEvents({ client, queryClient })
  subscribeBrowserEvents()
  subscribeWhatsappEvents(client)
  subscribeGoogleEvents(client)
}

function Root() {
  if (refine) {
    return <RefineToast />
  }

  if (toast) {
    return <AppointmentToast client={client} />
  }

  return <App client={client} />
}

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <Root />
    </QueryClientProvider>
  </React.StrictMode>,
)
