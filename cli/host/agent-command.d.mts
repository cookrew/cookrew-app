// Types for cli/host/agent-command.mjs, read by tests/acp-agent-command.test.ts.

export interface AgentCommand {
  file: string
  args: string[]
  options: { windowsVerbatimArguments?: boolean }
}

export function cmdArgument(arg: string, twice?: boolean): string
export function windowsWhich(word: string, env: Record<string, string | undefined>, exists?: (file: string) => boolean): string | null
export function agentCommand(
  bin: string,
  args: string[],
  options?: { env?: Record<string, string | undefined>; platform?: NodeJS.Platform; exists?: (file: string) => boolean }
): AgentCommand // throws (code EINVAL) for an argument a .cmd cannot take safely
