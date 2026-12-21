import type { HarnessId } from '../harness'

/**
 * COOKREW'S OWN MCP SERVER FOR EVERY AGENT IT SPAWNS (design
 * docs/artifact-mcp-design-2026-12-22): `cookrew mcp`, the person as tools
 * (artifact-tools.ts). A stdio server, started by the harness from the pane's
 * own `cookrew`, so it speaks as that pane and needs no port or credential.
 *
 * Unlike Magpie's hub (shared-mcp.ts) it does not ride the card's route: a
 * card Magpie does not route gets it too. Its args go LAST on the line, after
 * the route's, and for claude it joins Magpie's one `--mcp-config` value when
 * there is one, because the flag is variadic.
 */

export const COOKREW_SERVER = 'cookrew'

const claudeConfig = (command: string): Record<string, unknown> => ({ type: 'stdio', command, args: ['mcp'] })

/** `args` (a spawn's, the Magpie hub's last when present) with Cookrew's server added; unchanged for a harness that takes none per process. */
export function withCookrewMcp(harness: HarnessId | null | undefined, args: readonly string[], command: string): string[] {
  if (harness === 'claude') {
    const at = args.lastIndexOf('--mcp-config')
    const said = at === -1 ? undefined : args[at + 1]
    if (said !== undefined && at + 2 === args.length) {
      try {
        const config = JSON.parse(said) as { mcpServers?: Record<string, unknown> }
        if (config && typeof config === 'object' && config.mcpServers && typeof config.mcpServers === 'object') {
          const merged = { ...config, mcpServers: { ...config.mcpServers, [COOKREW_SERVER]: claudeConfig(command) } }
          return [...args.slice(0, at), '--mcp-config', JSON.stringify(merged)]
        }
      } catch {
        // Not a config this file wrote: add ours as a second one.
      }
    }
    return [...args, '--mcp-config', JSON.stringify({ mcpServers: { [COOKREW_SERVER]: claudeConfig(command) } })]
  }
  if (harness === 'codex') {
    return [...args, '-c', `mcp_servers.${COOKREW_SERVER}.command="${command.replace(/(["\\])/g, '\\$1')}"`, '-c', `mcp_servers.${COOKREW_SERVER}.args=["mcp"]`]
  }
  // opencode, pi, agy, devin, alma read MCP servers from their own config files; dsh takes only an http server.
  return [...args]
}
