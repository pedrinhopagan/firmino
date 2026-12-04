import { Store } from "@tanstack/react-store"
import type { RefineJob } from "@src/shared/prompt-refine"
import type { EngineClient } from "../engine-client"

const reconnectDelayMs = 1_000

export const refineStore = new Store<{ job?: RefineJob | null }>({})

export function subscribeRefineEvents(client: EngineClient) {
  async function listen() {
    while (true) {
      try {
        for await (const job of await client.refine.events()) {
          refineStore.setState(() => ({ job }))
        }
      } catch (error) {
        console.error("O refino de prompt foi interrompido", error)
      }

      await new Promise((resolve) => setTimeout(resolve, reconnectDelayMs))
    }
  }

  void listen()
}
