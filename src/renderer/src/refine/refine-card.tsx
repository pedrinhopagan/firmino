import { ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, XMarkIcon } from "@heroicons/react/16/solid"
import { useStore } from "@tanstack/react-store"
import { useEffect } from "react"
import type { RefineJob } from "@src/shared/prompt-refine"
import { fitNotice } from "../ui/fit-notice"
import { IconButton } from "../ui/icon-button"
import { refineStore } from "./refine-events"

const closeAfterMs = { done: 3_000, failed: 6_000 }
const doneNotes = {
  draft: "Já está no rascunho da thread",
  changed: "O rascunho mudou. Copiei o resultado para colar com Ctrl+V",
  clipboard: "Copiei o resultado para colar com Ctrl+V",
}

function firstLine(text?: string) {
  return text?.trim().split("\n")[0] ?? ""
}

function shown(job: RefineJob) {
  if (job.status === "capturing" || job.status === "refining") {
    return { icon: <ArrowPathIcon className="animate-spin text-muted-foreground motion-reduce:animate-none" />, title: "Refinando prompt…", note: firstLine(job.original) || "Lendo o rascunho" }
  }

  if (job.status === "failed") {
    return { icon: <ExclamationTriangleIcon className="text-destructive-foreground" />, title: "Não deu para refinar", note: job.error }
  }

  return { icon: <CheckCircleIcon className="text-primary" />, title: "Prompt refinado", note: doneNotes[job.destination ?? "clipboard"] }
}

function close() {
  void window.desktop.closeToast()
}

function RefineCard({ job }: { job: RefineJob }) {
  const { icon, title, note } = shown(job)

  useEffect(() => {
    if (job.status !== "done" && job.status !== "failed") {
      return
    }

    const timer = setTimeout(close, closeAfterMs[job.status])

    return () => clearTimeout(timer)
  }, [job.status])

  return (
    <section className="flex items-center gap-2.5 rounded-lg border bg-popover py-1.5 pr-1.5 pl-3 text-foreground shadow-[0_1px_2px_rgb(0_0_0/8%),0_8px_20px_-12px_rgb(0_0_0/30%)]" aria-label="Refino de prompt" aria-live="polite">
      <span className="flex shrink-0 [&>svg]:size-3.5" aria-hidden="true">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-xs font-medium">{title}</span>
        <span className="line-clamp-2 text-xs text-muted-foreground" title={job.refined ?? job.original}>{note}</span>
      </span>
      <IconButton className="size-6 [&>svg]:size-3.5" label="Fechar" tooltipPlacement="left" onClick={close}>
        <XMarkIcon aria-hidden="true" />
      </IconButton>
    </section>
  )
}

/** The refine notice window's root: one quiet card at the bottom right, which Main sizes to it. It closes a while after the refine ends, or on its button. */
export function RefineToast() {
  const job = useStore(refineStore, (state) => state.job)

  if (!job) {
    return null
  }

  return (
    <div ref={fitNotice} className="p-3">
      <RefineCard job={job} />
    </div>
  )
}
