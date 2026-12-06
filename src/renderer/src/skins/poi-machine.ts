import type { ITheme } from '@xterm/xterm'
import { POI_ACCENT } from '../../../shared/skins'
import type { Pal } from './skin-look'

// Palette of Interest (poi-theme 0.1.0, MIT), by pseudoyu.
// https://poi.pseudoyu.com/tokens/machine.json — window, screen, and terminal.
export const POI_CLASSIC: Pal = {
  dark: false,
  paper: '#d4ccb8', paper2: '#c9c1ac', card: '#f7f3e8', sheet: '#efe9da',
  ink: '#1d1b17', ink2: '#3f3a31', mute: '#5a5447', faint: '#8c8471',
  signal: '#a3261c', good: '#2a6436', warn: '#6e4f00',
  blue: '#1f3a8a', ai: '#5a2f84', media: '#5a5447', dev: '#2a6436'
}

export const POI_MONITOR: Pal = {
  dark: true,
  paper: '#050505', paper2: '#101010', card: '#141414', sheet: '#1c1c1b',
  ink: '#e2e2df', ink2: '#c9c9c6', mute: '#8b8b88', faint: '#3c3c3a',
  signal: '#ff453a', good: '#5ec98b', warn: '#e3c04a',
  blue: '#7daeff', ai: '#c3a9ec', media: '#8b8b88', dev: '#8fd3d9'
}

const POI_NAVY = '#0c1a3d'
const POI_ON_ACCENT = '#0a0a0a'

export const POI_TERMINAL: Readonly<ITheme> = {
  background: POI_NAVY, foreground: '#ece4cf', cursor: POI_ACCENT, cursorAccent: POI_NAVY,
  selectionBackground: POI_ACCENT, selectionForeground: POI_ON_ACCENT,
  black: POI_MONITOR.card, red: '#d63a30', green: '#4fb07a', yellow: '#c9ba22',
  blue: '#4d8df7', magenta: '#a78bd4', cyan: '#6cb6bd', white: POI_MONITOR.ink2,
  brightBlack: '#8d93a8', brightRed: POI_MONITOR.signal, brightGreen: POI_MONITOR.good,
  brightYellow: POI_ACCENT, brightBlue: POI_MONITOR.blue, brightMagenta: POI_MONITOR.ai,
  brightCyan: POI_MONITOR.dev, brightWhite: '#f4f4f2'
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
  --fv-ink: ${POI_MONITOR.ink};
  --fv-muted: ${POI_MONITOR.mute};
  --fv-soft: ${POI_MONITOR.ink2};
  --fv-wait: ${POI_MONITOR.signal};
  --sumi-watch: ${POI_MONITOR.dev};
  background: ${POI_MONITOR.paper2};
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
