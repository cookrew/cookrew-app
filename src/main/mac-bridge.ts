import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

/**
 * THE MAC, AS A COMPUTER-USE SCREEN: WHAT IS ON IT, AND A HAND TO DRIVE IT.
 *
 * Both halves are JavaScript for Automation run by `osascript`, which ships
 * with every Mac — no helper binary to build, sign or notarise (this
 * machine's command-line tools cannot link Swift at all). macOS attributes
 * what osascript does to the app that started it, so Cookrew's own grants
 * are the ones that count: Screen Recording for window titles and capture,
 * Accessibility for input.
 *
 * LISTING is one short run per call: the displays and the on-screen windows,
 * front to back, with their bounds in global points (top-left origin, the
 * space CGEvent coordinates are in).
 *
 * INPUT is one long-lived run reading JSON lines on stdin and answering one
 * line each, so a click costs a pipe write, not a process start. Every line
 * is a closed operation — click, drag, scroll, key, type — with numbers and a
 * string; there is no path from the line to a script. Typing posts the text
 * one UTF-16 unit per key event (CGEventKeyboardSetUnicodeString), which
 * types any language without asking for Automation of System Events.
 *
 * THE HAND ASKS ABOUT THE LOCK ITSELF, on every operation, inside the helper:
 * a cached answer would leave a window where keys land in the lock screen's
 * password field. A locked session gets no event, with one exception: `unlock`,
 * which only remote-unlock.ts sends and no viewer or agent verb can reach. It
 * uses physical key codes, because a secure field ignores a bare unicode event.
 */

export interface MacDisplay {
  /** 1-based, main first — the numbering `screencapture -D` uses. */
  readonly index: number
  readonly id: number
  /** A display set aside for a Cookrew phone session, not a normal picker source. */
  readonly phoneScreen?: true
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MacWindow {
  readonly id: number
  /** The process that owns it: the picker leaves out Cookrew's own. */
  readonly pid?: number
  readonly app: string
  /** Empty without Screen Recording: macOS hides titles from apps that may not capture. */
  readonly title: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MacScreens {
  readonly displays: readonly MacDisplay[]
  readonly windows: readonly MacWindow[]
}

const LIST_SCRIPT = `
ObjC.import('CoreGraphics'); ObjC.import('AppKit')
const displays = $.NSScreen.screens.js.map((s, i) => {
  const id = s.deviceDescription.objectForKey('NSScreenNumber').js
  const b = $.CGDisplayBounds(id)
  const owned = s.localizedName.js === 'Cookrew Phone'
  return { index: i + 1, id, x: b.origin.x, y: b.origin.y, width: b.size.width, height: b.size.height, ...(owned ? { phoneScreen: true } : {}) }
})
const raw = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || []
const windows = raw.filter((w) => w.kCGWindowLayer === 0 && w.kCGWindowBounds && w.kCGWindowBounds.Width > 40 && w.kCGWindowBounds.Height > 40).map((w) => ({
  id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, app: w.kCGWindowOwnerName || '', title: w.kCGWindowName || '',
  x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height
}))
JSON.stringify({ displays, windows })
`

/** One window by id, on screen or not: null when the window server no longer knows it. */
const WINDOW_SCRIPT = `
ObjC.import('CoreGraphics')
function run(argv) {
  const raw = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionIncludingWindow, Number(argv[0])))) || []
  return JSON.stringify(raw.length > 0 ? { app: raw[0].kCGWindowOwnerName || '' } : null)
}
`

/** Asks in a process started now: macOS fixes THIS app's Screen Recording answer at its launch. */
const SESSION_SCRIPT = `
ObjC.import('CoreGraphics'); ObjC.import('Foundation')
ObjC.bindFunction('CGSessionCopyCurrentDictionary', ['id', []])
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []])
ObjC.bindFunction('CGDisplayIsAsleep', ['bool', ['unsigned int']])
ObjC.bindFunction('CGMainDisplayID', ['unsigned int', []])
const session = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary()) || {}
JSON.stringify({ locked: session.CGSSessionScreenIsLocked === true || session.kCGSSessionOnConsoleKey === false, displayAsleep: $.CGDisplayIsAsleep($.CGMainDisplayID()), grant: $.CGPreflightScreenCaptureAccess() })
`

/**
 * Which app macOS holds responsible for this process. A permission belongs to
 * that app, and it follows the launch: started from a terminal it is the
 * terminal, whatever bundle the binary sits in. A child inherits it, so this
 * helper reads the same answer main would.
 *
 * The path and never the pid: once that terminal session has gone the pid names this
 * process, while TCC goes on asking about the path. Reading the pid, the card said
 * "turn on Electron" for a row that could never appear (measured 2026-11-06).
 */
const LISTED_APP_SCRIPT = `
ObjC.import('Foundation')
ObjC.bindFunction('getpid', ['int', []])
ObjC.bindFunction('responsibility_get_responsible_for_pid', ['int', ['int', 'void *', 'void *', 'void *', 'void *']])
const pid = $.NSMutableData.dataWithLength(8)
const unique = $.NSMutableData.dataWithLength(8)
const room = $.NSMutableData.dataWithData($.NSData.alloc.initWithBase64EncodedStringOptions('ABAAAAAAAAA=', 0))
const path = $.NSMutableData.dataWithLength(4096)
// Its own pid, unless a caller named one: a pane hosted by a server whose launcher has gone
// answers for launchd, so a test asks about the app's pid instead ($.NSProcessInfo reads the env).
const named = (() => {
  try {
    const said = $.NSProcessInfo.processInfo.environment.objectForKey('COOKREW_LISTED_APP_PID').js
    const asked = said ? parseInt(said, 10) : NaN
    return asked > 0 ? asked : $.getpid()
  } catch (e) {
    return $.getpid()
  }
})()
const failed = $.responsibility_get_responsible_for_pid(named, pid.mutableBytes, unique.mutableBytes, room.mutableBytes, path.mutableBytes)
const found = failed ? '' : $.NSString.alloc.initWithDataEncoding(path, $.NSUTF8StringEncoding).js.split(String.fromCharCode(0))[0]
const bundle = /^(.*?\\.app)\\//.exec(found)
bundle ? bundle[1] : ''
`

export const MAC_INPUT_SCRIPT = `
ObjC.import('Foundation'); ObjC.import('CoreGraphics'); ObjC.import('AppKit')
ObjC.bindFunction('CGSessionCopyCurrentDictionary', ['id', []])
const locked = () => { const session = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary()) || {}; return session.CGSSessionScreenIsLocked === true || session.kCGSSessionOnConsoleKey === false }
const COMMAND = 0x100000
const SHIFT = 0x20000
// Shift, Control, Option, Command: nothing else rides on a key (no Caps Lock, no Fn).
const MODIFIERS = 0x20000 | 0x40000 | 0x80000 | 0x100000
const stdin = $.NSFileHandle.fileHandleWithStandardInput
const stdout = $.NSFileHandle.fileHandleWithStandardOutput
const say = (s) => stdout.writeData($(s + '\\n').dataUsingEncoding($.NSUTF8StringEncoding))
let dry = false
// Where a live drag holds the left button down, and its click count; null when it is up.
let held = null
// The press before this one: where, when, and which click of a row it was.
let last = null
const NEAR = 4
const post = (ev) => { if (!dry) $.CGEventPost(0, ev) }
const mouse = (type, x, y, clicks, button) => { const ev = $.CGEventCreateMouseEvent(null, type, { x, y }, button || 0); $.CGEventSetIntegerValueField(ev, 1, clicks || 1); post(ev) }
const away = (p, x, y) => Math.hypot(x - p.x, y - p.y) > NEAR
// An app reads a double click off the event, not off the clock: posted events carry the count
// themselves. The viewer's when it said one; otherwise counted as the system counts a mouse's.
const clicksAt = (x, y, said) => {
  const at = Date.now()
  const again = last !== null && at - last.at <= $.NSEvent.doubleClickInterval * 1000 && !away(last, x, y)
  const clicks = said === 2 || said === 3 ? said : again ? Math.min(last.clicks + 1, 3) : 1
  last = { x, y, at, clicks }
  return clicks
}
const num = (v) => { if (typeof v !== 'number' || !isFinite(v)) throw new Error('bad number'); return v }
const atLock = () => { const session = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary()) || {}; return session.CGSSessionScreenIsLocked === true && session.kCGSSessionOnConsoleKey !== false }
const stillAtLock = () => { if (!atLock()) throw new Error('not locked') }
const press = (k) => {
  const code = num(k.code)
  const unit = Ref('unsigned short'); unit[0] = num(k.unit)
  for (const down of [true, false]) { const ev = $.CGEventCreateKeyboardEvent(null, code, down); if (k.shift === true) $.CGEventSetFlags(ev, SHIFT); $.CGEventKeyboardSetUnicodeString(ev, 1, unit); post(ev) }
  delay(0.03)
}
const unlockScreen = (op) => {
  stillAtLock()
  if (!Array.isArray(op.keys) || op.keys.length === 0 || op.keys.length > 128) throw new Error('bad keys')
  // Any key brings the password field up; shift types nothing into it.
  for (const down of [true, false]) post($.CGEventCreateKeyboardEvent(null, 56, down))
  delay(0.7)
  // Touch ID can open the Mac mid-way: nothing after that may reach the front app.
  op.keys.forEach((k) => { stillAtLock(); press(k) })
  stillAtLock()
  press({ code: 36, unit: 13 })
}
function run(op) {
  dry = op.dry === true
  if (op.op === 'ping') return
  if (op.op === 'unlock') return unlockScreen(op)
  if (locked()) throw new Error('the screen is locked')
  switch (op.op) {
    case 'click': {
      const x = num(op.x), y = num(op.y)
      if (op.button === 'right') { last = null; mouse(5, x, y); mouse(3, x, y, 1, 1); delay(0.02); mouse(4, x, y, 1, 1); return }
      const clicks = clicksAt(x, y, op.count); mouse(5, x, y); mouse(1, x, y, clicks); delay(0.02); mouse(2, x, y, clicks); return
    }
    case 'drag': {
      const x1 = num(op.x1), y1 = num(op.y1), x2 = num(op.x2), y2 = num(op.y2), steps = 12
      const pause = Math.min(Math.max(num(op.ms), 60), 2000) / 1000 / steps
      last = null
      mouse(5, x1, y1); mouse(1, x1, y1)
      for (let i = 1; i <= steps; i++) { mouse(6, x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps); delay(pause) }
      mouse(2, x2, y2); return
    }
    case 'down': { const x = num(op.x), y = num(op.y); if (held) mouse(2, held.x, held.y, held.clicks); const clicks = clicksAt(x, y, op.count); mouse(5, x, y); mouse(1, x, y, clicks); held = { x, y, clicks }; return }
    case 'move': { const x = num(op.x), y = num(op.y); if (!held) return; if (last && away(last, x, y)) last = null; mouse(6, x, y, held.clicks); held = { x, y, clicks: held.clicks }; return }
    case 'up': { if (!held) return; const x = num(op.x), y = num(op.y), clicks = held.clicks; held = null; mouse(2, x, y, clicks); return }
    case 'scroll': { mouse(5, num(op.x), num(op.y)); post($.CGEventCreateScrollWheelEvent2(null, 0, 2, -Math.round(num(op.dy)), -Math.round(num(op.dx)), 0)); return }
    case 'key': {
      const code = num(op.code)
      const flags = op.cmd === true ? COMMAND : typeof op.flags === 'number' ? (op.flags & MODIFIERS) : 0
      for (const down of [true, false]) { const ev = $.CGEventCreateKeyboardEvent(null, code, down); if (flags !== 0) $.CGEventSetFlags(ev, flags); post(ev) }
      return
    }
    case 'type': {
      if (typeof op.text !== 'string' || op.text.length > 2000) throw new Error('bad text')
      for (let i = 0; i < op.text.length; i++) {
        const unit = Ref('unsigned short'); unit[0] = op.text.charCodeAt(i)
        for (const down of [true, false]) { const ev = $.CGEventCreateKeyboardEvent(null, 0, down); $.CGEventKeyboardSetUnicodeString(ev, 1, unit); post(ev) }
      }
      return
    }
    default: throw new Error('unknown op')
  }
}
let pending = ''
for (;;) {
  const data = stdin.availableData
  // A string in JXA, so comparing it as it comes never ends this and the loop spins a core.
  if (Number(data.length) === 0) break
  pending += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js
  let nl
  while ((nl = pending.indexOf('\\n')) >= 0) {
    const line = pending.slice(0, nl); pending = pending.slice(nl + 1)
    try { run(JSON.parse(line)); say('ok') } catch (e) { say('err ' + String(e).slice(0, 200)) }
  }
}
// The hand is leaving with a button still down: it comes up where it was. A locked session gets no event at all.
if (held && !locked()) mouse(2, held.x, held.y, held.clicks)
`

const OSASCRIPT = '/usr/bin/osascript'
const HELPER_LEAVE_MS = 8000

export interface MacSessionFacts {
  readonly locked: boolean
  readonly displayAsleep: boolean
  readonly grant: boolean | null
}

/** The lock, the main display and a fresh answer about Screen Recording, in one short run. Rejects when it cannot tell. */
export function readMacSession(timeoutMs = 4000): Promise<MacSessionFacts> {
  return new Promise((resolve, reject) => {
    execFile(OSASCRIPT, ['-l', 'JavaScript', '-e', SESSION_SCRIPT], { timeout: timeoutMs }, (error, stdout) => {
      if (error) return reject(new Error(`could not read this Mac's session: ${error.message.split('\n')[0]}`))
      try {
        const facts = JSON.parse(String(stdout)) as Record<string, unknown>
        resolve({ locked: facts.locked === true, displayAsleep: facts.displayAsleep === true, grant: typeof facts.grant === 'boolean' ? facts.grant : null })
      } catch {
        reject(new Error("could not read the answer about this Mac's session"))
      }
    })
  })
}

/**
 * The bundle System Settings files this process's permissions under. Null when nothing can say: the name falls back on the binary's own bundle.
 * `pid` asks about another process instead (a test asks about the running app, not about the pane that hosts it).
 */
export function readMacListedApp(timeoutMs = 4000, pid?: number): Promise<string | null> {
  // Read at call time, so a test can point it at a fake script that answers like the real one.
  const bin = process.env.COOKREW_OSASCRIPT ?? OSASCRIPT
  const named = pid !== undefined && Number.isSafeInteger(pid) && pid > 0 ? { ...process.env, COOKREW_LISTED_APP_PID: String(pid) } : process.env
  return new Promise((resolve) => {
    execFile(bin, ['-l', 'JavaScript', '-e', LISTED_APP_SCRIPT], { timeout: timeoutMs, env: named }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim() || null)
    })
  })
}

/**
 * THE WINDOW LIST, ASKED OF A HELPER THAT STAYS. One osascript started per
 * list costs its launch every time (a second and more on a busy Mac), and a
 * window card asks before every tap and key. The helper answers each line on
 * its stdin with one list, read from the window server then: tens of
 * milliseconds. NSScreen's displays are read once (no run loop turns in it),
 * so it ends itself the moment the displays are not the ones it started with,
 * and the list is read the old way until the next helper is up.
 */
const LIST_HELPER_SCRIPT = `
ObjC.import('Foundation'); ObjC.import('CoreGraphics'); ObjC.import('AppKit')
ObjC.bindFunction('CGGetActiveDisplayList', ['int', ['unsigned int', 'void *', 'unsigned int *']])
const stdin = $.NSFileHandle.fileHandleWithStandardInput
const stdout = $.NSFileHandle.fileHandleWithStandardOutput
const say = (s) => stdout.writeData($(s + '\\n').dataUsingEncoding($.NSUTF8StringEncoding))
const screens = $.NSScreen.screens.js.map((s, i) => ({ index: i + 1, id: s.deviceDescription.objectForKey('NSScreenNumber').js, owned: s.localizedName.js === 'Cookrew Phone' }))
const active = () => { const count = Ref('unsigned int'); $.CGGetActiveDisplayList(0, null, count); return count[0] }
const started = active()
const list = () => {
  const displays = screens.map((s) => {
    const b = $.CGDisplayBounds(s.id)
    return { index: s.index, id: s.id, x: b.origin.x, y: b.origin.y, width: b.size.width, height: b.size.height, ...(s.owned ? { phoneScreen: true } : {}) }
  })
  if (active() !== started || displays.some((d) => !(d.width > 0 && d.height > 0))) return null
  const raw = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || []
  const windows = raw.filter((w) => w.kCGWindowLayer === 0 && w.kCGWindowBounds && w.kCGWindowBounds.Width > 40 && w.kCGWindowBounds.Height > 40).map((w) => ({
    id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, app: w.kCGWindowOwnerName || '', title: w.kCGWindowName || '',
    x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height
  }))
  return JSON.stringify({ displays, windows })
}
let stale = false
while (!stale) {
  const data = stdin.availableData
  if (Number(data.length) === 0) break
  const asked = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js.split('\\n').length - 1
  for (let i = 0; i < asked; i++) {
    let answer = null
    try { answer = list() } catch (e) { answer = null }
    if (answer === null) { stale = true; say('stale') } else say(answer)
  }
}
`

/** A list helper nobody has asked for this long leaves. */
const LIST_HELPER_IDLE_MS = 30_000

interface ListWaiter {
  resolve: (screens: MacScreens) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** The helper that stays (LIST_HELPER_SCRIPT): started on first use, gone when idle, answers in order. */
export class MacLister {
  private child: ChildProcessWithoutNullStreams | null = null
  private waiters: ListWaiter[] = []
  private idle: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly spawnHelper: () => ChildProcessWithoutNullStreams = () => spawn(OSASCRIPT, ['-l', 'JavaScript', '-e', LIST_HELPER_SCRIPT])) {}

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child
    const child = this.spawnHelper()
    const waiters: ListWaiter[] = []
    let buffered = ''
    this.waiters = waiters
    const fail = (why: string): void => {
      if (this.child === child) this.child = null
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error(why))
      }
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffered += chunk
      let nl: number
      while ((nl = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, nl)
        buffered = buffered.slice(nl + 1)
        const waiter = waiters.shift()
        if (!waiter) continue
        clearTimeout(waiter.timer)
        try {
          if (line === 'stale') throw new Error('the displays changed')
          waiter.resolve(JSON.parse(line) as MacScreens)
        } catch (error) {
          waiter.reject(error instanceof Error ? error : new Error(String(error)))
          // Its displays are not this Mac's any more, or it is out of step: the next ask starts another.
          fail('the list helper is leaving')
          child.stdin.end()
        }
      }
    })
    child.on('exit', () => fail('the list helper stopped'))
    child.on('error', () => fail('the list helper could not start'))
    child.stdin.on('error', () => undefined)
    child.stderr.on('data', () => undefined)
    // Nothing waits on it to end: a process that is done leaves with it still up.
    child.unref()
    this.child = child
    return child
  }

  list(timeoutMs = 5000): Promise<MacScreens> {
    const child = this.ensure()
    const waiters = this.waiters
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), LIST_HELPER_IDLE_MS)
    this.idle.unref?.()
    return new Promise<MacScreens>((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = waiters.findIndex((w) => w.timer === timer)
        if (at >= 0) waiters.splice(at, 1)
        reject(new Error('the list helper did not answer in time'))
        // Out of step now: answers would pair with the wrong waiter.
        child.kill()
      }, timeoutMs)
      waiters.push({ resolve, reject, timer })
      child.stdin.write('\n')
    })
  }

  close(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    const child = this.child
    this.child = null
    child?.stdin.end()
  }
}

let lister: MacLister | null = null

/** One osascript, started for this list alone: what the helper that stays falls back on. */
function listMacScreensOnce(timeoutMs: number): Promise<MacScreens> {
  return new Promise((resolve, reject) => {
    execFile(OSASCRIPT, ['-l', 'JavaScript', '-e', LIST_SCRIPT], { timeout: timeoutMs }, (error, stdout) => {
      if (error) return reject(new Error(`could not list this Mac's windows: ${error.message.split('\n')[0]}`))
      try {
        resolve(JSON.parse(String(stdout)) as MacScreens)
      } catch {
        reject(new Error("could not read this Mac's window list"))
      }
    })
  })
}

export function listMacScreens(timeoutMs = 5000): Promise<MacScreens> {
  lister ??= new MacLister()
  return lister.list(timeoutMs).catch(() => listMacScreensOnce(timeoutMs))
}

/** The app holding this window id, wherever the window is; null when it has closed. A failed lookup rejects: it proves nothing. */
export function macWindowAlive(id: number, timeoutMs = 5000): Promise<{ readonly app: string } | null> {
  return new Promise((resolve, reject) => {
    execFile(OSASCRIPT, ['-l', 'JavaScript', '-e', WINDOW_SCRIPT, String(id)], { timeout: timeoutMs }, (error, stdout) => {
      if (error) return reject(new Error(`could not look up this window: ${error.message.split('\n')[0]}`))
      try {
        resolve(JSON.parse(String(stdout)) as { app: string } | null)
      } catch {
        reject(new Error('could not read the answer about this window'))
      }
    })
  })
}

/** Mac virtual key codes for the key names the gesture vocabulary speaks. */
const MAC_KEYS: Record<string, number> = {
  return: 36,
  delete: 51,
  tab: 48,
  escape: 53,
  space: 49,
  up: 126,
  down: 125,
  left: 123,
  right: 124,
  // ANSI positions, for the chords a viewer sends (⌘C, ⌘V and the rest).
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '9': 25, '7': 26, '8': 28, '0': 29,
  o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
  // What an agent's combo can name too (mac-ax.ts · parseKeyCombo).
  home: 115, end: 119, pageup: 116, pagedown: 121, forwarddelete: 117,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111
}

export const macKeyCode = (name: string): number | null => MAC_KEYS[name] ?? SYMBOL_KEYS[name] ?? null

/** CGEventFlags for the gesture's modifier words: shift, ctrl, alt, cmd; anything else is nothing. */
export function macKeyFlags(mods: readonly string[]): number {
  const bits: Readonly<Record<string, number>> = { shift: 0x20000, ctrl: 0x40000, alt: 0x80000, cmd: 0x100000 }
  return mods.reduce((flags, mod) => flags | (bits[mod] ?? 0), 0)
}

/** One character as a key press; `code` -1 when no key makes it, and only `unit` can say it. */
export interface MacKeystroke {
  readonly code: number
  readonly shift: boolean
  readonly unit: number
}

const SYMBOL_KEYS: Readonly<Record<string, number>> = { ' ': 49, '-': 27, '=': 24, '[': 33, ']': 30, '\\': 42, ';': 41, "'": 39, ',': 43, '.': 47, '/': 44, '`': 50 }
const SHIFTED: Readonly<Record<string, string>> = { '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`' }

/** ANSI positions, as the rest of this file assumes. */
export function macKeystrokes(text: string): MacKeystroke[] {
  return Array.from({ length: text.length }, (_, i): MacKeystroke => {
    const char = text[i]
    const unit = text.charCodeAt(i)
    const base = SHIFTED[char] ?? (/[A-Z]/.test(char) ? char.toLowerCase() : char)
    const code = MAC_KEYS[base] ?? SYMBOL_KEYS[base]
    return code === undefined ? { code: -1, shift: false, unit } : { code, shift: base !== char, unit }
  })
}

/** The lock screen's one operation. A character no key makes would only spend an attempt. */
export function macUnlockOp(password: string): { op: 'unlock'; keys: readonly MacKeystroke[] } {
  const keys = macKeystrokes(password)
  if (keys.some((key) => key.code < 0)) throw new Error('This password cannot be typed from here: it has a character no key makes')
  return { op: 'unlock', keys }
}

export type MacOp =
  | { op: 'ping' }
  /** `count`: which click of a row this is, when the viewer's own mouse said; the hand counts otherwise. */
  | { op: 'click'; x: number; y: number; count?: number; button?: 'right' }
  | { op: 'drag'; x1: number; y1: number; x2: number; y2: number; ms: number }
  | { op: 'down'; x: number; y: number; count?: number }
  | { op: 'move'; x: number; y: number }
  | { op: 'up'; x: number; y: number }
  | { op: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { op: 'key'; code: number; cmd?: true; flags?: number }
  | { op: 'type'; text: string }
  | { op: 'unlock'; keys: readonly MacKeystroke[] }

interface Waiter {
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * The long-lived input hand. Started on first use, restarted after it dies,
 * answers in order. `dry` builds every event and posts none — for tests that
 * must never move the owner's mouse.
 */
export class MacInput {
  private child: ChildProcessWithoutNullStreams | null = null
  /** Each helper's own: one on its way out must not touch the next one's work. */
  private waiters: Waiter[] = []

  constructor(
    private readonly options: { dry?: boolean; timeoutMs?: number; spawnHelper?: () => ChildProcessWithoutNullStreams } = {}
  ) {}

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child
    const child = (this.options.spawnHelper ?? (() => spawn(OSASCRIPT, ['-l', 'JavaScript', '-e', MAC_INPUT_SCRIPT])))()
    const waiters: Waiter[] = []
    let buffered = ''
    this.waiters = waiters
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffered = this.onOutput(buffered + chunk, waiters)
    })
    child.on('exit', () => {
      if (this.child === child) this.child = null
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('the input helper stopped'))
      }
    })
    child.on('error', () => undefined)
    // A write to a helper that just died is EPIPE on stdin; without a
    // listener that is an uncaught exception in main. The exit handler
    // already failed the waiters.
    child.stdin.on('error', () => undefined)
    child.stderr.on('data', () => undefined)
    this.child = child
    return child
  }

  /** Answers every whole line; what is left is the start of the next. */
  private onOutput(text: string, waiters: Waiter[]): string {
    let rest = text
    let nl: number
    while ((nl = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, nl)
      rest = rest.slice(nl + 1)
      const waiter = waiters.shift()
      if (!waiter) continue
      clearTimeout(waiter.timer)
      if (line === 'ok') waiter.resolve()
      else waiter.reject(new Error(line.replace(/^err\s*/, 'the Mac refused the input: ')))
    }
    return rest
  }

  send(op: MacOp): Promise<void> {
    const child = this.ensure()
    const waiters = this.waiters
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = waiters.findIndex((w) => w.timer === timer)
        if (at >= 0) waiters.splice(at, 1)
        reject(new Error('the Mac did not take the input in time'))
        // Out of step now: answers would pair with the wrong waiter.
        child.kill()
      }, this.options.timeoutMs ?? 8000)
      waiters.push({ resolve, reject, timer })
      child.stdin.write(`${JSON.stringify(this.options.dry ? { ...op, dry: true } : op)}\n`)
    })
  }

  /** True when it let go. A password going into a lock screen is never cut off. */
  closeWhenIdle(): boolean {
    if (this.waiters.length > 0) return false
    this.close()
    return true
  }

  /**
   * Ends stdin, and the helper leaves when the op in hand is done: killed now, a drag
   * would leave the mouse button down. One that hangs goes after the longest op. If
   * this process dies first the pipe closes all the same, and it leaves by itself.
   */
  close(): void {
    const child = this.child
    this.child = null
    if (!child) return
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), HELPER_LEAVE_MS)
    timer.unref?.()
    child.once('exit', () => clearTimeout(timer))
  }
}
