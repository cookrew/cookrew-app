/**
 * A SYSTEM SETTINGS PAGE, WITH COOKREW BESIDE IT (owner, 2026-11-29: "learn
 * from UU Remote: open the page, and let the person drag the app straight
 * in"). Whatever macOS keeps behind a switch the app cannot turn itself
 * (notifications, Screen Recording, Accessibility) opens on its exact page,
 * and a small panel floats beside it: the Cookrew icon to drag into the list,
 * one line of what to switch, and it closes by itself once the switch is on.
 *
 * Pure: the words, the page addresses, where the panel stands and its page.
 * The window and the drag are settings-guide-window.ts.
 */

export type GuidePane = 'notifications' | 'screen' | 'accessibility'

export interface GuideCopy {
  readonly title: string
  readonly steps: readonly string[]
  /** The page's list takes an app dropped on it: the icon is offered to drag. */
  readonly drag: boolean
  readonly url: (bundleId: string) => string
  /** A test notification can be sent from the panel. */
  readonly test: boolean
}

export const GUIDE: Readonly<Record<GuidePane, GuideCopy>> = {
  notifications: {
    title: 'Let Cookrew notify you',
    steps: ['Turn on Allow notifications', 'Alert style: Temporary (or Persistent)', 'Turn on Play sound for notification', 'Sharing your screen? Notifications › Allow when mirroring or sharing'],
    drag: false,
    url: (id) => `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${encodeURIComponent(id)}`,
    test: true
  },
  screen: {
    title: 'Let Cookrew see this screen',
    steps: ['Drag Cookrew into the list above', 'Turn its switch on'],
    drag: true,
    url: () => 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    test: false
  },
  accessibility: {
    title: 'Let Cookrew use this Mac’s keys and pointer',
    steps: ['Drag Cookrew into the list above', 'Turn its switch on'],
    drag: true,
    url: () => 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    test: false
  }
}

export const isGuidePane = (value: unknown): value is GuidePane => value === 'notifications' || value === 'screen' || value === 'accessibility'

export const GUIDE_SIZE = { width: 360, height: 268 } as const

interface Area {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * Where the panel stands: to the right of the middle of the screen, where
 * System Settings (which opens in the middle) does not cover it, and never
 * past the screen's edge.
 */
export function guidePlace(work: Area, size: { width: number; height: number } = GUIDE_SIZE): { x: number; y: number } {
  const gap = 24
  const right = work.x + work.width - size.width - gap
  const besideSettings = work.x + Math.round(work.width / 2) + 380
  const x = Math.max(work.x + gap, Math.min(besideSettings, right))
  const y = work.y + Math.max(gap, Math.round((work.height - size.height) / 2))
  return { x, y }
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

/** The panel's page. `icon` is a data: URL of the app's icon; `guide` is the preload's bridge. */
export function guideHtml(pane: GuidePane, icon: string | null): string {
  const copy = GUIDE[pane]
  const steps = copy.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')
  const face = icon ? `<img src="${escapeHtml(icon)}" alt="" draggable="false">` : '<span class="ph"></span>'
  const tile = copy.drag
    ? `<div class="tile drag" draggable="true" id="tile" title="Drag into the list">${face}<span>Cookrew</span><em>drag me ↑</em></div>`
    : `<div class="tile">${face}<span>Cookrew</span></div>`
  const test = copy.test ? '<button id="test" type="button">Send a test</button>' : ''
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root{color-scheme:light dark;--bg:#fbf7f3;--ink:#221a16;--mute:#7a6c64;--line:#e6dcd4;--accent:#c2412d}
@media (prefers-color-scheme:dark){:root{--bg:#1d1916;--ink:#f3ece6;--mute:#a8998f;--line:#3a322c}}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:13px/1.45 -apple-system,system-ui,sans-serif;-webkit-user-select:none;overflow:hidden}
body{padding:14px 16px;display:flex;flex-direction:column;gap:10px;-webkit-app-region:drag;border:1px solid var(--line);border-radius:12px}
h1{font-size:14px;margin:0;padding-right:22px}
ol{margin:0;padding-left:18px;color:var(--mute)}
.row{display:flex;align-items:center;gap:12px}
.tile{-webkit-app-region:no-drag;display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px dashed var(--line);border-radius:10px;min-width:150px}
.tile img,.tile .ph{width:40px;height:40px;border-radius:9px;display:block;background:var(--line)}
.tile span{font-weight:600}.tile em{font-style:normal;color:var(--accent);font-size:11px;margin-left:auto}
.tile.drag{cursor:grab;border-color:var(--accent)}
.foot{display:flex;gap:8px;margin-top:auto;justify-content:flex-end}
button{-webkit-app-region:no-drag;font:inherit;border:1px solid var(--line);background:transparent;color:var(--ink);border-radius:8px;padding:4px 12px;cursor:pointer}
button.main{background:var(--ink);color:var(--bg);border-color:var(--ink)}
#x{position:absolute;top:10px;right:12px;border:0;padding:0 4px;color:var(--mute)}
</style></head><body>
<button id="x" type="button" aria-label="Close">✕</button>
<h1>${escapeHtml(copy.title)}</h1>
<div class="row">${tile}<ol>${steps}</ol></div>
<div class="foot">${test}<button id="done" class="main" type="button">Done</button></div>
<script>
const g = window.guide
const tile = document.getElementById('tile')
if (tile) tile.addEventListener('dragstart', (e) => { e.preventDefault(); g.drag() })
document.getElementById('x').onclick = () => g.close()
document.getElementById('done').onclick = () => g.close()
const t = document.getElementById('test'); if (t) t.onclick = () => g.test()
</script></body></html>`
}
