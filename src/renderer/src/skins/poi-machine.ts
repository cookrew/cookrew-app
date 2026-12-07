import type { ITheme } from '@xterm/xterm'
import { POI_ACCENT } from '../../../shared/skins'
import type { Pal } from './skin-look'

// Palette of Interest (poi-theme 0.1.0, MIT), by pseudoyu.
// https://poi.pseudoyu.com/tokens/machine.json — window, screen, and terminal.
export const POI_CLASSIC: Pal = {
  dark: false,
  paper: '#d8cfb9', paper2: '#c6bca6', card: '#e8dfc9', sheet: '#e2d8c1',
  ink: '#201d18', ink2: '#4b4538', mute: '#6f6757', faint: '#9a8f78',
  signal: '#a7503f', good: '#5d7f57', warn: '#b07c2f',
  blue: '#6d84a3', ai: '#8f7c9e', media: '#a7503f', dev: '#5d7f57'
}

export const POI_MONITOR: Pal = {
  dark: true,
  paper: '#171611', paper2: '#1f1d17', card: '#26231c', sheet: '#2c2820',
  ink: '#ebe3d0', ink2: '#cfc6b2', mute: '#968c78', faint: '#4a443a',
  signal: '#c4705e', good: '#84a27a', warn: '#c19a4a',
  blue: '#8fa6c2', ai: '#b19ab8', media: '#c4705e', dev: '#84a27a'
}

export const POI_NAVY = '#16264a'
export const POI_MONITOR_2 = '#1f3157'
const POI_ON_ACCENT = '#201d18'

export const POI_TERMINAL: Readonly<ITheme> = {
  background: POI_NAVY, foreground: '#e6ddc7', cursor: POI_ACCENT, cursorAccent: POI_NAVY,
  selectionBackground: POI_MONITOR_2, selectionForeground: '#f1e8d2',
  black: '#7d8fb0', red: '#cf8371', green: '#8aa376', yellow: '#d9bf66',
  blue: '#8fa8c6', magenta: '#b294b8', cyan: '#88aeab', white: '#ddd3bf',
  brightBlack: '#93a5c3', brightRed: '#d48874', brightGreen: '#a0bb8a',
  brightYellow: POI_ACCENT, brightBlue: '#a7bedb', brightMagenta: '#c7a9cd',
  brightCyan: '#9ec7c3', brightWhite: '#f3ecda'
}

export const POI_SANS = "'IBM Plex Sans', Inter, 'PingFang SC', sans-serif"
export const POI_MONO = "'IBM Plex Mono', 'JetBrains Mono', 'SF Mono', Menlo, monospace"

/** Local window chrome only; do not restyle a web page embedded in a card. */
export const poiRules = (scope: string): string => {
  const frame = '.zv-fullview:is(.agent, .item) .zv-fv-card'
  return `${scope} { --font-mono: ${POI_MONO}; }
${scope} :is(${frame}, .cr-sheet.gs-sheet, .cr-prompt, .popout-terminal) {
  border-radius: 0;
  border-color: var(--poi-edge);
}
${scope} ${frame} { box-shadow: none; }
${scope} .zv-fullview { background-image: none; }
${scope} .zv-fullview :is(.cr-stage-term, .stg-item-pane) { border-radius: 0; }
${scope} ${frame} > .zv-fv-head {
  --fv-ink: ${POI_CLASSIC.ink};
  --fv-muted: ${POI_CLASSIC.mute};
  --fv-soft: ${POI_CLASSIC.ink2};
  --fv-wait: ${POI_CLASSIC.signal};
  --sumi-watch: ${POI_CLASSIC.dev};
  background: ${POI_CLASSIC.paper2};
  border-bottom: 1px solid var(--poi-edge);
}
${scope} ${frame} > .zv-fv-head .zv-fv-arts-btn:hover:not(:disabled) { background: ${POI_MONITOR.sheet}; }
${scope} ${frame} > .zv-fv-head .zv-fv-face:not(.browser) { color: var(--sumi-ink); }
${scope} ${frame} > .zv-fv-head .zv-fv-who b { color: var(--sumi-gold); }
${scope} :is(.zv-fullview, .lod-overlay) .popout-terminal {
  --cr-terminal-viewport: ${POI_NAVY};
  background: ${POI_NAVY};
}
${scope} :is(.cr-btn, .cr-prompt input):focus-visible {
  outline: 2px solid var(--sumi-seal);
  outline-offset: 2px;
}`
}


/** Every colour POI Machine is allowed to use: its two palettes, the one monitor pair, the terminal and the accent. */
export const POI_COLORS: ReadonlySet<string> = new Set(
  [
    ...Object.values(POI_CLASSIC).filter((v): v is string => typeof v === 'string' && v.startsWith('#')),
    ...Object.values(POI_MONITOR).filter((v): v is string => typeof v === 'string' && v.startsWith('#')),
    ...Object.values(POI_TERMINAL).filter((v): v is string => typeof v === 'string' && v.startsWith('#')),
    POI_NAVY,
    POI_MONITOR_2,
    POI_ACCENT
  ].map((c) => c.toLowerCase())
)
