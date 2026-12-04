import { z } from "zod"

/**
 * Where the Google connections stand: the connected accounts in the order they were connected, whether a consent waits in the system browser,
 * and why the last attempt or session ended.
 */
export const googleStatus = z.object({
  accounts: z.array(z.string()),
  connecting: z.boolean(),
  error: z.string().optional(),
})

export type GoogleStatus = z.infer<typeof googleStatus>
