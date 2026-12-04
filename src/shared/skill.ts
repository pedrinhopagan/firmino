import { z } from "zod"

export const skillSummary = z.object({
  name: z.string().min(1),
  description: z.string(),
})

export type SkillSummary = z.infer<typeof skillSummary>
