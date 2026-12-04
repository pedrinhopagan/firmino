import { ClaudeSession } from "./claude"
import { CodexSession } from "./codex"
import type { ProviderSessionOptions } from "./provider"

export const providerSessions = {
  codex: (options: ProviderSessionOptions) => new CodexSession(options),
  claude: (options: ProviderSessionOptions) => new ClaudeSession(options),
}
