import { eventIterator, oc } from "@orpc/contract"
import { z } from "zod"
import { appointment } from "./appointment"
import { conversationEvent, conversationMessage, favoriteModel, messageImageUpload, providerChoice, providerLoginEvent, providerStatus, questionAnswers } from "./conversation"
import { discordStatus } from "./discord"
import { googleStatus } from "./google"
import { storedMemory } from "./memory"
import { externalObservationSpan } from "./observation"
import { refineJob, refineRecord, refineSettings } from "./prompt-refine"
import { routine } from "./routine"
import { skillSummary } from "./skill"
import { trigger } from "./trigger"
import { whatsappStatus } from "./whatsapp"

const healthOutput = z.object({
  status: z.literal("ready"),
  runtime: z.string(),
  startedAt: z.string(),
})

const busy = { TURN_RUNNING: {} }
/** A Zen container id, 0 for the default identity. */
const zenIdentity = z.int().min(0)

export const engineContract = {
  health: oc.output(healthOutput).route({ method: "GET", path: "/health" }),
  observations: {
    rendererSpan: oc.input(externalObservationSpan).route({ method: "POST", path: "/observations/renderer-span" }),
  },
  conversation: {
    messages: oc.input(z.object({ before: z.int().optional() })).output(z.object({ messages: z.array(conversationMessage), before: z.int().optional() })).route({ method: "GET", path: "/conversation/messages" }),
    send: oc.errors(busy).input(z.object({
      text: z.string().trim().default(""),
      images: z.array(messageImageUpload).max(10).optional(),
    }).refine((input) => input.text.length > 0 || (input.images?.length ?? 0) > 0, "Escreva uma mensagem ou anexe uma imagem.")).output(conversationMessage).route({ method: "POST", path: "/conversation/messages" }),
    events: oc.output(eventIterator(conversationEvent)).route({ method: "GET", path: "/conversation/events" }),
    interrupt: oc.route({ method: "POST", path: "/conversation/interrupt" }),
    /** Answers the agent's open questions; without answers, dismisses them. */
    answer: oc.input(z.object({ id: z.string(), answers: questionAnswers.optional() })).route({ method: "POST", path: "/conversation/answer" }),
    /** An image on this computer that a reply or a step of the work shows, by absolute path. */
    image: oc.input(z.object({ path: z.string() })).output(z.instanceof(Blob)).route({ method: "GET", path: "/conversation/image" }),
  },
  skills: {
    list: oc.output(z.array(skillSummary)).route({ method: "GET", path: "/skills" }),
  },
  providers: {
    status: oc.output(z.array(providerStatus)).route({ method: "GET", path: "/providers/status" }),
    active: oc.output(providerChoice).route({ method: "GET", path: "/providers/active" }),
    choose: oc.errors(busy).input(providerChoice).output(providerChoice).route({ method: "POST", path: "/providers/active" }),
    /** Opens the provider's sign-in page; the stream ends when the sign-in finishes, and aborting it cancels the sign-in. */
    login: oc.input(z.object({ id: z.string() })).output(eventIterator(providerLoginEvent)).route({ method: "POST", path: "/providers/login" }),
    /** The code Claude's sign-in page shows, for the sign-in in progress. */
    loginCode: oc.input(z.object({ id: z.string(), code: z.string().trim().min(1) })).route({ method: "POST", path: "/providers/login/code" }),
    /** The favorite models, in the order the user starred them. */
    favorites: oc.output(z.array(favoriteModel)).route({ method: "GET", path: "/providers/favorites" }),
    toggleFavorite: oc.input(favoriteModel).output(z.array(favoriteModel)).route({ method: "POST", path: "/providers/favorites" }),
  },
  memory: {
    /** Every memory the agent recorded and did not forget, oldest first. */
    list: oc.output(z.array(storedMemory)).route({ method: "GET", path: "/memory" }),
    forget: oc.input(z.object({ id: z.int() })).route({ method: "DELETE", path: "/memory" }),
    clear: oc.route({ method: "POST", path: "/memory/clear" }),
  },
  routines: {
    /** Every Rotina, repeating and one-time, oldest first. */
    list: oc.output(z.array(routine)).route({ method: "GET", path: "/routines" }),
    /** Pauses or resumes one Rotina. */
    setEnabled: oc.input(z.object({ id: z.string(), enabled: z.boolean() })).output(routine).route({ method: "PATCH", path: "/routines" }),
    remove: oc.input(z.object({ id: z.string() })).route({ method: "DELETE", path: "/routines" }),
  },
  refine: {
    start: oc.route({ method: "POST", path: "/refine" }),
    events: oc.output(eventIterator(refineJob.nullable())).route({ method: "GET", path: "/refine/events" }),
    settings: oc.output(refineSettings).route({ method: "GET", path: "/refine/settings" }),
    configure: oc.input(refineSettings).output(refineSettings).route({ method: "POST", path: "/refine/settings" }),
    last: oc.output(refineRecord.nullable()).route({ method: "GET", path: "/refine/last" }),
  },
  appointments: {
    /** Every Compromisso, by day and time, first as they are and then again after every change. */
    events: oc.output(eventIterator(z.array(appointment))).route({ method: "GET", path: "/appointments/events" }),
    complete: oc.input(z.object({ id: z.string() })).route({ method: "POST", path: "/appointments/complete" }),
    /** Closes the alert outside the app; the card stays until the Compromisso is done. */
    dismiss: oc.input(z.object({ id: z.string() })).route({ method: "POST", path: "/appointments/dismiss" }),
    remove: oc.input(z.object({ id: z.string() })).route({ method: "DELETE", path: "/appointments" }),
  },
  triggers: {
    /** Every Gatilho, oldest first. */
    list: oc.output(z.array(trigger)).route({ method: "GET", path: "/triggers" }),
    /** Pauses or resumes one Gatilho. */
    setEnabled: oc.input(z.object({ id: z.string(), enabled: z.boolean() })).output(trigger).route({ method: "PATCH", path: "/triggers" }),
    remove: oc.input(z.object({ id: z.string() })).route({ method: "DELETE", path: "/triggers" }),
  },
  zen: {
    /** The Zen account the browser imports; absent until the user chooses one. */
    identity: oc.output(z.object({ identity: zenIdentity.optional() })).route({ method: "GET", path: "/zen/identity" }),
    choose: oc.input(z.object({ identity: zenIdentity })).route({ method: "POST", path: "/zen/identity" }),
  },
  whatsapp: {
    /** The current status first, then every change. */
    events: oc.output(eventIterator(whatsappStatus)).route({ method: "GET", path: "/whatsapp/events" }),
    link: oc.output(whatsappStatus).route({ method: "POST", path: "/whatsapp/link" }),
    unlink: oc.route({ method: "POST", path: "/whatsapp/unlink" }),
  },
  google: {
    /** The current status first, then every change. */
    events: oc.output(eventIterator(googleStatus)).route({ method: "GET", path: "/google/events" }),
    /** Opens Google's consent page for one more account; `account` preselects it on Google's chooser. */
    connect: oc.input(z.object({ account: z.email().optional() }).optional()).output(googleStatus).route({ method: "POST", path: "/google/connect" }),
    /** Cancels a consent in progress. */
    cancel: oc.route({ method: "POST", path: "/google/cancel" }),
    /** Revokes one account's connection. */
    disconnect: oc.input(z.object({ account: z.string().min(1) })).route({ method: "POST", path: "/google/disconnect" }),
  },
  discord: {
    status: oc.output(discordStatus).route({ method: "GET", path: "/discord/status" }),
    /** Checks the token the user pasted with Discord and keeps it. */
    connect: oc.input(z.object({ token: z.string().trim().min(1) })).output(discordStatus).route({ method: "POST", path: "/discord/connect" }),
    /** Forgets the token. */
    disconnect: oc.route({ method: "POST", path: "/discord/disconnect" }),
  },
}
