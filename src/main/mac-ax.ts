import { execFile } from 'node:child_process'

/**
 * A MAC WINDOW'S ELEMENTS, FOR AN AGENT: WHAT IS THERE, AND A HAND THAT NEEDS NO POINTER.
 *
 * A screenshot makes an agent guess where a button is; the window's
 * accessibility tree says it: every control with its role, its words, its
 * value, whether it is enabled, and where it is. `cookrew browser snapshot`
 * on a Mac screen card prints that tree with a ref per element (e1, e2…),
 * and `click`, `fill`, `menu` and `action` take a ref instead of a point.
 *
 * An element is acted on THROUGH ACCESSIBILITY (AXPress, AXValue, AXShowMenu):
 * the owner's pointer does not move, nothing comes to the front, and a window
 * behind another one can still be pressed. Only a control with no press of
 * its own is clicked at its middle, through the same pixel hand as `tap`,
 * and the answer says so.
 *
 * Like mac-bridge.ts this is JavaScript for Automation, so Cookrew's own
 * Accessibility grant is the one asked (no helper to sign, no prompt: a
 * process that is not trusted just gets an error back). Each call is one short
 * osascript run with one JSON argument: a closed operation, never a script.
 *
 * TWO THINGS LEARNED THE HARD WAY (2026-12-19):
 *   - An AXUIElement must cross the bridge as `void *`. Typed `id`, JXA's
 *     wrapper cache hands back the same object for different elements of one
 *     app (every child read as the AXApplication itself).
 *   - While the session is locked every call answers kAXErrorCannotComplete.
 *     The script asks about the lock first and refuses in words.
 *
 * WHAT IS NEVER READ OR WRITTEN: a secure text field's value (macOS does not
 * give it out, and this does not ask), and no `fill` goes into one: a
 * password is the person's to type (`cookrew browser handoff`).
 */

export const MAC_AX_SCRIPT = `
ObjC.import('Foundation'); ObjC.import('CoreGraphics'); ObjC.import('ApplicationServices')
ObjC.bindFunction('CGSessionCopyCurrentDictionary', ['id', []])
ObjC.bindFunction('AXUIElementCreateApplication', ['void *', ['int']])
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['void *', 'id', 'void **']])
ObjC.bindFunction('AXUIElementCopyMultipleAttributeValues', ['int', ['void *', 'id', 'int', 'void **']])
ObjC.bindFunction('AXUIElementCopyActionNames', ['int', ['void *', 'void **']])
ObjC.bindFunction('AXUIElementPerformAction', ['int', ['void *', 'id']])
ObjC.bindFunction('AXUIElementSetAttributeValue', ['int', ['void *', 'id', 'id']])
ObjC.bindFunction('AXUIElementSetMessagingTimeout', ['int', ['void *', 'float']])
ObjC.bindFunction('CFArrayGetCount', ['long', ['void *']])
ObjC.bindFunction('CFArrayGetValueAtIndex', ['void *', ['void *', 'long']])
ObjC.bindFunction('CFGetTypeID', ['unsigned long', ['void *']])
ObjC.bindFunction('AXUIElementGetTypeID', ['unsigned long', []])
ObjC.bindFunction('AXValueGetTypeID', ['unsigned long', []])
ObjC.bindFunction('CFArrayGetTypeID', ['unsigned long', []])
let windowIdOf = null
try { ObjC.bindFunction('_AXUIElementGetWindow', ['int', ['void *', 'unsigned int *']]); windowIdOf = (el) => { const id = Ref('unsigned int'); return $._AXUIElementGetWindow(el, id) === 0 ? Number(id[0]) : null } } catch (e) {}
const ELEMENT = $.AXUIElementGetTypeID(), VALUE = $.AXValueGetTypeID(), ARRAY = $.CFArrayGetTypeID()
const MAX_TEXT = 160
const locked = () => { const s = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary()) || {}; return s.CGSSessionScreenIsLocked === true || s.kCGSSessionOnConsoleKey === false }
const fail = (code, message) => { const e = new Error(message); e.code = code; throw e }
const get = (el, name) => { const out = Ref(); return $.AXUIElementCopyAttributeValue(el, $(name), out) === 0 ? out[0] : null }
const count = (arr) => (arr && $.CFGetTypeID(arr) === ARRAY ? Number($.CFArrayGetCount(arr)) : 0)
const at = (arr, i) => $.CFArrayGetValueAtIndex(arr, i)
const cut = (s) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '…' : s)
function plain(p) {
  if (!p) return null
  const type = $.CFGetTypeID(p)
  if (type === ELEMENT || type === ARRAY) return null
  if (type === VALUE) {
    const d = String(ObjC.unwrap(ObjC.castRefToObject(p).description))
    let m = /x:(-?[\\d.]+) y:(-?[\\d.]+)/.exec(d); if (m) return { x: Number(m[1]), y: Number(m[2]) }
    m = /w:(-?[\\d.]+) h:(-?[\\d.]+)/.exec(d); if (m) return { w: Number(m[1]), h: Number(m[2]) }
    return null
  }
  const v = ObjC.unwrap(ObjC.castRefToObject(p))
  if (typeof v === 'string') return cut(v)
  if (typeof v === 'number' || typeof v === 'boolean') return v
  return null
}
const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v : undefined)
const frameOf = (pos, size) => (pos && size && typeof pos.x === 'number' && typeof size.w === 'number' ? [Math.round(pos.x), Math.round(pos.y), Math.round(size.w), Math.round(size.h)] : null)
function appFor(pid) {
  if (!(pid > 0)) fail('bad', 'no app')
  const app = $.AXUIElementCreateApplication(pid)
  $.AXUIElementSetMessagingTimeout(app, 3)
  return app
}
function windowFor(app, op) {
  const wins = get(app, 'AXWindows')
  const n = count(wins)
  if (n === 0) fail('nowindow', 'the app shows no window to accessibility')
  const b = op.bounds
  let byFrame = null
  for (let i = 0; i < n; i++) {
    const w = at(wins, i)
    if (windowIdOf && op.windowId && windowIdOf(w) === op.windowId) return w
    if (b) {
      const f = frameOf(plain(get(w, 'AXPosition')), plain(get(w, 'AXSize')))
      if (f && Math.abs(f[0] - b.x) <= 2 && Math.abs(f[1] - b.y) <= 2 && Math.abs(f[2] - b.width) <= 2 && Math.abs(f[3] - b.height) <= 2) byFrame = byFrame || w
    }
  }
  if (byFrame) return byFrame
  fail('nowindow', 'that window is not among the app\\'s windows any more')
}
const ATTRS = ['AXRole', 'AXSubrole', 'AXTitle', 'AXDescription', 'AXValue', 'AXEnabled', 'AXFocused', 'AXPosition', 'AXSize', 'AXChildren', 'AXPlaceholderValue']
function tree(op) {
  const app = appFor(op.pid)
  const win = windowFor(app, op)
  const names = $(ATTRS)
  const max = Math.min(Math.max(Number(op.max) || 3000, 1), 6000)
  const nodes = []
  let truncated = false
  const walk = (el, path) => {
    if (nodes.length >= max) { truncated = true; return }
    const out = Ref()
    if ($.AXUIElementCopyMultipleAttributeValues(el, names, 0, out) !== 0) return
    const vals = out[0]
    const v = (i) => plain(at(vals, i))
    const role = v(0)
    if (typeof role !== 'string') return
    const node = { p: path.join('.'), r: role }
    const sub = text(v(1)); if (sub) node.s = sub
    const title = text(v(2)); if (title) node.t = title
    const desc = text(v(3)); if (desc) node.d = desc
    const value = v(4)
    if (role !== 'AXSecureTextField' && (typeof value === 'number' || typeof value === 'boolean' || text(value))) node.v = value
    const hint = text(v(10)); if (hint) node.h = hint
    if (v(5) === false) node.e = 0
    if (v(6) === true) node.f = 1
    const frame = frameOf(v(7), v(8)); if (frame) node.b = frame
    nodes.push(node)
    if (path.length >= 40) return
    const kids = at(vals, 9)
    const n = count(kids)
    for (let i = 0; i < n; i++) walk(at(kids, i), path.concat(i))
  }
  walk(win, [])
  return { title: text(plain(get(win, 'AXTitle'))) || '', nodes, truncated }
}
function find(op) {
  const app = appFor(op.pid)
  let el = windowFor(app, op)
  const path = String(op.path) === '' ? [] : String(op.path).split('.').map(Number)
  for (const i of path) {
    const kids = get(el, 'AXChildren')
    if (!(i >= 0 && i < count(kids))) fail('stale', 'the element is gone')
    el = at(kids, i)
  }
  if (plain(get(el, 'AXRole')) !== op.role) fail('stale', 'the element there is not the one that was seen')
  return el
}
function actions(el) {
  const out = Ref()
  if ($.AXUIElementCopyActionNames(el, out) !== 0) return []
  const list = []
  for (let i = 0; i < count(out[0]); i++) { const a = plain(at(out[0], i)); if (typeof a === 'string') list.push(a) }
  return list
}
function act(op) {
  const el = find(op)
  const frame = frameOf(plain(get(el, 'AXPosition')), plain(get(el, 'AXSize')))
  const can = actions(el)
  const perform = (name) => { if ($.AXUIElementPerformAction(el, $(name)) !== 0) fail('refused', name + ' was refused') }
  switch (op.action) {
    case 'press':
      if (can.indexOf('AXPress') < 0) return { done: false, frame, actions: can }
      perform('AXPress'); return { done: true, frame }
    case 'menu':
      if (can.indexOf('AXShowMenu') < 0) fail('noaction', 'it has no menu (its actions: ' + (can.join(', ') || 'none') + ')')
      perform('AXShowMenu'); return { done: true, frame }
    case 'named':
      if (typeof op.name !== 'string' || can.indexOf(op.name) < 0) fail('noaction', 'it has no ' + op.name + ' (its actions: ' + (can.join(', ') || 'none') + ')')
      perform(op.name); return { done: true, frame }
    case 'set': {
      if (op.role === 'AXSecureTextField') fail('secure', 'secure')
      const now = plain(get(el, 'AXValue'))
      const value = typeof now === 'number' ? $.NSNumber.numberWithDouble(Number(op.value)) : $(String(op.value))
      if (typeof now === 'number' && !isFinite(Number(op.value))) fail('bad', 'this element takes a number')
      const err = $.AXUIElementSetAttributeValue(el, $('AXValue'), value)
      if (err !== 0) fail('refused', 'its value cannot be set (' + err + ')')
      return { done: true, frame, value: plain(get(el, 'AXValue')) }
    }
    default: fail('bad', 'unknown action')
  }
}
function menu(op) {
  const app = appFor(op.pid)
  const bar = get(app, 'AXMenuBar')
  const key = String(op.key).toLowerCase()
  const mask = Number(op.mask)
  const look = (menuEl, depth) => {
    const items = get(menuEl, 'AXChildren')
    for (let i = 0; i < count(items); i++) {
      const item = at(items, i)
      const ch = plain(get(item, 'AXMenuItemCmdChar'))
      if (typeof ch === 'string' && ch.toLowerCase() === key) {
        const mods = plain(get(item, 'AXMenuItemCmdModifiers'))
        if ((typeof mods === 'number' ? mods : 0) === mask) return { found: true, enabled: plain(get(item, 'AXEnabled')) !== false, title: text(plain(get(item, 'AXTitle'))) || '' }
      }
      if (depth < 3) {
        const subs = get(item, 'AXChildren')
        for (let j = 0; j < count(subs); j++) { const hit = look(at(subs, j), depth + 1); if (hit) return hit }
      }
    }
    return null
  }
  const tops = get(bar, 'AXChildren')
  for (let i = 0; i < count(tops); i++) {
    const subs = get(at(tops, i), 'AXChildren')
    for (let j = 0; j < count(subs); j++) { const hit = look(at(subs, j), 1); if (hit) return hit }
  }
  return { found: false }
}
function run(argv) {
  try {
    const op = JSON.parse(argv[0])
    if (locked()) fail('locked', 'the screen is locked')
    switch (op.op) {
      case 'tree': return JSON.stringify(tree(op))
      case 'act': return JSON.stringify(act(op))
      case 'menu': return JSON.stringify(menu(op))
      default: fail('bad', 'unknown op')
    }
  } catch (e) {
    return JSON.stringify({ error: String(e && e.message ? e.message : e).slice(0, 300), code: (e && e.code) || 'failed' })
  }
}
`

// MARK: the operations

export interface AxWindowRef {
  readonly pid: number
  readonly windowId: number
  /** The window's bounds in global points, for when the window id cannot be read off the element. */
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}

export type AxAction = 'press' | 'menu' | 'set' | 'named'

export type AxOp =
  | ({ op: 'tree'; max?: number } & AxWindowRef)
  | ({ op: 'act'; path: string; role: string; action: AxAction; value?: string; name?: string } & AxWindowRef)
  | { op: 'menu'; pid: number; key: string; mask: number }

/** One element as the script sends it, short keys to keep a big window small. */
export interface AxRawNode {
  /** Child indices from the window, joined by dots ('' is the window). */
  readonly p: string
  readonly r: string
  readonly s?: string
  readonly t?: string
  readonly d?: string
  readonly v?: string | number | boolean
  readonly h?: string
  readonly e?: 0
  readonly f?: 1
  /** x, y, width, height in global points. */
  readonly b?: readonly [number, number, number, number]
}

export interface AxRawTree {
  readonly title: string
  readonly nodes: readonly AxRawNode[]
  readonly truncated: boolean
}

export interface AxActResult {
  readonly done: boolean
  readonly frame: readonly [number, number, number, number] | null
  readonly actions?: readonly string[]
  readonly value?: string | number | boolean | null
}

export interface AxMenuHit {
  readonly found: boolean
  readonly enabled?: boolean
  readonly title?: string
}

/** Why an operation was refused, by the script's own code: stale refs and a lock read differently to an agent. */
export class AxError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'AxError'
  }
}

export interface MacAx {
  tree(window: AxWindowRef, max?: number): Promise<AxRawTree>
  act(window: AxWindowRef, element: { path: string; role: string }, action: AxAction, extra?: { value?: string; name?: string }): Promise<AxActResult>
  menu(pid: number, key: string, mask: number): Promise<AxMenuHit>
}

export type AxRunner = (op: AxOp) => Promise<string>

const OSASCRIPT = '/usr/bin/osascript'

export const osascriptAxRunner =
  (timeoutMs = 20_000): AxRunner =>
  (op) =>
    new Promise((resolve, reject) => {
      execFile(OSASCRIPT, ['-l', 'JavaScript', '-e', MAC_AX_SCRIPT, JSON.stringify(op)], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(new AxError('failed', `the accessibility reader did not answer: ${error.message.split('\n')[0]}`))
        resolve(String(stdout))
      })
    })

function parse<T>(raw: string): T {
  let answer: unknown
  try {
    answer = JSON.parse(raw)
  } catch {
    throw new AxError('failed', 'the accessibility reader gave an answer that is not JSON')
  }
  if (answer && typeof answer === 'object' && 'error' in answer) {
    const { error, code } = answer as { error: unknown; code: unknown }
    throw new AxError(typeof code === 'string' ? code : 'failed', String(error))
  }
  return answer as T
}

export function macAx(run: AxRunner = osascriptAxRunner()): MacAx {
  return {
    tree: async (window, max) => parse<AxRawTree>(await run({ op: 'tree', ...window, ...(max ? { max } : {}) })),
    act: async (window, element, action, extra = {}) =>
      parse<AxActResult>(await run({ op: 'act', ...window, path: element.path, role: element.role, action, ...extra })),
    menu: async (pid, key, mask) => parse<AxMenuHit>(await run({ op: 'menu', pid, key, mask }))
  }
}

// MARK: the tree, as an agent reads it

/** What a ref stands for: enough to find the element again and to check it is still the same one. */
export interface AxElementRef {
  readonly windowId: number
  readonly path: string
  readonly role: string
  /** In the card's points, clipped to the card: where the cursor goes and what is outlined. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null
  /** A few words for the owner's cursor label. */
  readonly label: string
}

export interface AxView {
  readonly lines: readonly string[]
  readonly refs: ReadonlyMap<string, AxElementRef>
  /** Lines left out past the cap. */
  readonly more: number
}

/** The most lines a snapshot prints: past this an agent should narrow the card (a window, a roi). */
export const AX_MAX_LINES = 500

/** Roles that are something to do: they get a line even with no words of their own. */
const ACTIONABLE = new Set([
  'AXButton', 'AXCheckBox', 'AXRadioButton', 'AXTextField', 'AXTextArea', 'AXSecureTextField', 'AXComboBox',
  'AXPopUpButton', 'AXMenuButton', 'AXSlider', 'AXIncrementor', 'AXLink', 'AXMenuItem', 'AXMenuBarItem',
  'AXDisclosureTriangle', 'AXColorWell', 'AXSearchField', 'AXTab', 'AXRow', 'AXCell', 'AXStepper', 'AXSwitch', 'AXToggle'
])
/** Roles that only hold others: a line only when they have words. */
const QUIET = new Set(['AXGroup', 'AXScrollArea', 'AXSplitGroup', 'AXLayoutArea', 'AXLayoutItem', 'AXUnknown', 'AXSplitter', 'AXScrollBar', 'AXValueIndicator', 'AXMatte', 'AXRuler'])

const quote = (s: string): string => JSON.stringify(s.replace(/\s+/g, ' ').trim())
const roleName = (role: string): string => role.replace(/^AX/, '')

/** The words an element is known by, in the order a person would say them. */
function wordsOf(node: AxRawNode): string | null {
  const said = node.t ?? node.d ?? (typeof node.v === 'string' && node.r === 'AXStaticText' ? node.v : undefined) ?? node.h
  return said ? said.replace(/\s+/g, ' ').trim() || null : null
}

/**
 * The tree as lines an agent reads, with a ref for each one it can act on,
 * and nothing outside `region` (global points: the card's display, window or roi).
 * A box is in the card's own points, so it is the space `tap` and the screenshot speak.
 */
export function formatAxTree(
  tree: AxRawTree,
  window: { id: number },
  region: { x: number; y: number; width: number; height: number },
  max = AX_MAX_LINES
): AxView {
  const lines: string[] = []
  const refs = new Map<string, AxElementRef>()
  /** Depths of the lines printed so far, by path: a line indents under its nearest printed ancestor. */
  const printedDepth = new Map<string, number>()
  let more = 0
  for (const node of tree.nodes) {
    if (node.p === '') continue
    const words = wordsOf(node)
    const hasValue = node.v !== undefined && node.r !== 'AXStaticText'
    const worth = ACTIONABLE.has(node.r) || ((words !== null || hasValue) && (!QUIET.has(node.r) || words !== null))
    if (!worth) continue
    const box = clipToRegion(node.b ?? null, region)
    if (node.b && !box) continue
    if (lines.length >= max) {
      more += 1
      continue
    }
    const ref = `e${refs.size + 1}`
    const parentDepth = nearestPrinted(node.p, printedDepth)
    const depth = parentDepth + 1
    printedDepth.set(node.p, depth)
    const parts = [ref.padEnd(5), roleName(node.s && node.s !== 'AXStandardWindow' ? node.s : node.r)]
    if (words) parts.push(quote(words))
    if (hasValue) parts.push(`= ${typeof node.v === 'string' ? quote(node.v) : String(node.v)}`)
    if (node.d && node.t && node.d !== node.t) parts.push(`~ ${quote(node.d)}`)
    if (node.e === 0) parts.push('[disabled]')
    if (node.f === 1) parts.push('[focused]')
    lines.push(`${'  '.repeat(depth)}${parts.join(' ')}`)
    refs.set(ref, { windowId: window.id, path: node.p, role: node.r, box, label: `${roleName(node.r)}${words ? ` "${words}"` : ''}`.slice(0, 60) })
  }
  return { lines, refs, more }
}

function nearestPrinted(path: string, printed: ReadonlyMap<string, number>): number {
  let at = path
  while (at.includes('.')) {
    at = at.slice(0, at.lastIndexOf('.'))
    const depth = printed.get(at)
    if (depth !== undefined) return depth
  }
  return -1
}

function clipToRegion(
  frame: readonly [number, number, number, number] | null,
  region: { x: number; y: number; width: number; height: number }
): AxElementRef['box'] {
  if (!frame) return null
  const [fx, fy, fw, fh] = frame
  const x1 = Math.max(fx, region.x)
  const y1 = Math.max(fy, region.y)
  const x2 = Math.min(fx + fw, region.x + region.width)
  const y2 = Math.min(fy + fh, region.y + region.height)
  if (x2 - x1 < 1 || y2 - y1 < 1) return null
  return { x: Math.round(x1 - region.x), y: Math.round(y1 - region.y), width: Math.round(x2 - x1), height: Math.round(y2 - y1) }
}

export const isElementRef = (word: string | undefined): word is string => typeof word === 'string' && /^@?e\d+$/.test(word)
export const refName = (word: string): string => word.replace(/^@/, '')

// MARK: keys

export type KeyModifier = 'ctrl' | 'alt' | 'shift' | 'cmd'

export interface KeyCombo {
  /** The gesture vocabulary's name: return, tab, up, f5, a, 1, '-'… */
  readonly name: string
  readonly mods: readonly KeyModifier[]
}

const MOD_WORDS: Readonly<Record<string, KeyModifier>> = {
  cmd: 'cmd', command: 'cmd', '⌘': 'cmd', meta: 'cmd', super: 'cmd', win: 'cmd',
  ctrl: 'ctrl', control: 'ctrl', '⌃': 'ctrl',
  alt: 'alt', option: 'alt', opt: 'alt', '⌥': 'alt',
  shift: 'shift', '⇧': 'shift'
}
const MOD_ORDER: readonly KeyModifier[] = ['ctrl', 'alt', 'shift', 'cmd']

const KEY_WORDS: Readonly<Record<string, string>> = {
  enter: 'return', return: 'return', kp_enter: 'return',
  tab: 'tab', escape: 'escape', esc: 'escape', space: 'space', ' ': 'space',
  backspace: 'delete', delete: 'delete', del: 'forwarddelete', forwarddelete: 'forwarddelete',
  up: 'up', down: 'down', left: 'left', right: 'right',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
  home: 'home', end: 'end', pageup: 'pageup', pagedown: 'pagedown', page_up: 'pageup', page_down: 'pagedown', prior: 'pageup', next: 'pagedown',
  minus: '-', equal: '=', comma: ',', period: '.', slash: '/', backslash: '\\', semicolon: ';', quote: "'", grave: '`', bracketleft: '[', bracketright: ']'
}

/** The keys every computer's hand knows, with or without ⌘/Ctrl: what a phone and the oldest hands speak too. */
export const BASIC_KEYS: ReadonlySet<string> = new Set(['return', 'delete', 'tab', 'escape', 'space', 'up', 'down', 'left', 'right'])

export const KEY_USAGE =
  'key takes a key or a combo: Enter Tab Escape Space Backspace Delete Up Down Left Right Home End PageUp PageDown F1–F12, a letter, a digit, ' +
  'or modifiers joined with + (cmd+s, ctrl+shift+t, alt+left)'

/** `cmd+shift+t`, `Return`, `ArrowUp`, `⌘S` → one key and its modifiers; throws the usage line for anything else. */
export function parseKeyCombo(raw: string): KeyCombo {
  const text = raw.trim()
  if (text === '') throw new Error(KEY_USAGE)
  const glyphs = /^([⌘⌃⌥⇧]+)(.+)$/u.exec(text)
  const words = glyphs ? [...Array.from(glyphs[1]), glyphs[2]] : text === '+' ? ['+'] : text.split('+').map((w) => w.trim())
  if (words.some((w) => w === '')) throw new Error(KEY_USAGE)
  const keyWord = words[words.length - 1]
  const mods = new Set<KeyModifier>()
  for (const word of words.slice(0, -1)) {
    const mod = MOD_WORDS[word.toLowerCase()]
    if (!mod) throw new Error(`'${word}' is not a modifier — ${KEY_USAGE}`)
    mods.add(mod)
  }
  const lower = keyWord.toLowerCase()
  const named = KEY_WORDS[lower] ?? (/^f([1-9]|1[0-2])$/.test(lower) ? lower : null)
  let name: string
  if (named) name = named
  else if (keyWord.length === 1 && /[a-z0-9\-=[\]\\;',./`]/i.test(keyWord)) {
    name = lower
    // A capital letter alone means the shifted letter, as xdotool reads it.
    if (keyWord !== lower) mods.add('shift')
  } else throw new Error(`'${keyWord}' is not a key — ${KEY_USAGE}`)
  return { name, mods: MOD_ORDER.filter((m) => mods.has(m)) }
}

/** The gesture's `mods`: absent with none, `cmd` alone as the viewers have always sent it, else joined in a fixed order. */
export const comboMods = (combo: KeyCombo): string | null => (combo.mods.length === 0 ? null : combo.mods.join('+'))

export const comboLabel = (combo: KeyCombo): string => [...combo.mods, combo.name].join('+')

/** kAXMenuItemModifier*: none is ⌘ alone; Shift 1, Option 2, Control 4, and 8 for no ⌘ at all. */
export function menuMask(mods: readonly KeyModifier[]): number {
  return (mods.includes('shift') ? 1 : 0) | (mods.includes('alt') ? 2 : 0) | (mods.includes('ctrl') ? 4 : 0) | (mods.includes('cmd') ? 0 : 8)
}

/** Exit code when a shortcut's menu item is greyed out: nothing was sent (alma cu press_key speaks the same). */
export const EXIT_MENU_DISABLED = 3

/** An agent's key gesture carries `ask: MENU_ASK` (use-commands.ts): the device asks the menu bar first. A viewer's never does. */
export const MENU_ASK = 'menu'

/** `Increment` → `AXIncrement`; a name already spelled AX… stays as it is. */
export const axActionName = (word: string): string => (/^AX[A-Z]/.test(word) ? word : `AX${word.charAt(0).toUpperCase()}${word.slice(1)}`)
