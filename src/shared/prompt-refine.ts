import { z } from "zod"
import { providerChoice } from "./conversation"

export const refineJob = z.object({
  status: z.enum(["capturing", "refining", "done", "failed"]),
  original: z.string().optional(),
  refined: z.string().optional(),
  destination: z.enum(["draft", "changed", "clipboard"]).optional(),
  error: z.string().optional(),
})

export const refineSettings = z.object({
  choice: providerChoice,
  skill: z.string().trim().min(1),
})

export const refineRecord = z.object({
  original: z.string(),
  refined: z.string(),
  at: z.string(),
})

export type RefineJob = z.infer<typeof refineJob>
export type RefineSettings = z.infer<typeof refineSettings>
