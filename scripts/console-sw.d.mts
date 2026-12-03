export const CONSOLE_OPEN_MESSAGE: 'cookrew-open'
/** `wasmShards`: the Wasm console's worker (scripts/console-wasm.mjs); without it, the React console's. */
export function consoleWorkerSource(input: { version: string; assets: readonly string[]; wasmShards?: boolean }): string
export function consoleWorkerKillSwitch(): string
