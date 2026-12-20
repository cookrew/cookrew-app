import { SITE_FRAMES } from './site-shell'
import { FRAME_SIZES } from './site-frame-sizes'
import { currentLang } from './site-lang'

/** Site pictures use the native app's own views on demo data. The hero combines desktop and phone film frames;
 * the other screenshots are individual renders of the same demo workspace. See scripts/site-film/README.md.
 * Pictures are served from the release commit, with their source in the markup and a description in the alt text.
 */
export type FrameSource = 'illustration' | 'composite' | 'recording'

export interface Frame {
  file: string
  alt: string
  caption: string
  /** The largest file's size (site-frame-sizes.ts, written by the script that crops the renders). */
  width: number
  height: number
  source: FrameSource
  /** Narrower copies of the same crop: <file>-<width>.jpg. */
  twins: readonly number[]
  /** Its own framing for a phone screen (<file>-phone.jpg), when the desktop framing would be too small to read there. */
  phone?: { width: number; height: number }
  /** A sparse picture (two faces) is drawn no wider than this many CSS px on a desktop, not blown up to the page. */
  maxWidth?: number
  /** The same render at night (<file>-night.jpg, the app's night palette): shown at night instead. */
  night?: Frame
}

export const sourceOf = (frame: Frame): FrameSource => frame.source

const demo = (file: string, alt: string, caption: string, source: FrameSource = 'illustration', maxWidth?: number): Frame => {
  const size = FRAME_SIZES[file]
  if (!size) throw new Error(`site-frames: no size for ${file}; check the screenshot export in scripts/site-film`)
  const at = (name: string): Frame | null => {
    const z = FRAME_SIZES[name]
    return z ? { file: name, alt, caption, source, width: z.width, height: z.height, twins: z.twins, ...(z.phone ? { phone: z.phone } : {}), ...(maxWidth ? { maxWidth } : {}) } : null
  }
  const night = at(file.replace(/\.jpg$/, '-night.jpg'))
  return { ...at(file)!, ...(night ? { night } : {}) }
}

export const DEMO = {
  hero: demo('demo-hero-devices.jpg', 'The Cookrew app on a desktop and on a phone, each with an agent’s question open as rows to pick',
    'Two screens of one workspace: on the desktop, Planner (Claude Code) asks before it publishes the notes; on the phone, Reviewer (Codex) asks about two routes. Each is a frame the app drew on demo data, set side by side in plain frames; not a photograph of devices.', 'composite'),
  routing: demo('demo-routing.jpg', 'Magpie’s Routing panel with the review group selected for Claude Code, Codex, OpenCode and Pi',
    'The Routing panel shows the four installed harnesses, their routing status and the review group set as the default.'),
  crewPhone: demo('demo-crew-phone.jpg', 'Release Room on the phone: Planner’s reply, and Reviewer waiting on you',
    'Release Room in the phone app (390 pt): Planner done, with its reply and the note it kept, and Reviewer on Codex needing you.'),
  ops: demo('demo-phone-shelf.jpg', 'The phone’s artifact shelf lists a phone screen, the main display, release notes and a checklist',
    'Release Room’s artifact shelf on a phone, with Checker’s screens and browser alongside Planner’s checklist.'),
  agents: demo('demo-agents.jpg', 'One workspace, four agents on four harnesses: Planner waiting on you, Reviewer working, Checker done, Notes resting',
    'Release Room in the desktop app: the bench lists Planner on Claude Code needing you, Reviewer on Codex working, Checker on OpenCode done and Notes on Pi resting; the board beside it carries each agent’s prompts and replies.'),
  workspaces: demo('demo-room-picker.jpg', 'The dock lists Release Room and Docs Site on Studio Mac, and Nightly Builds on Build Server',
    'The desktop dock shows each machine’s workspaces beside the crew’s conversation.'),
  hitlDesk: demo('demo-hitl-desk.jpg', 'Planner’s question, the prompt Claude Code is waiting on, mirrored as rows to pick',
    'The prompt Planner (Claude Code) is waiting on, publishing the v1.4 notes, mirrored as rows to pick, 1 to 3, or Esc (cropped to the question).'),
  artifacts: demo('demo-artifacts.jpg', 'The release checklist note open beside the crew',
    'The release-checklist note is open in the current workspace, with its checklist and the agent that made it.'),
  board: demo('demo-board.jpg', 'Board search for release finds agents, their earlier prompts, a browser and a note',
    'The Board search panel shows results for release in the demo workspace.'),
  devices: demo('demo-devices.jpg', 'Release Room in the desktop app: four agents on the bench, their prompts and replies on the board, four artifacts on the shelf',
    'Release Room in the desktop app at the instant of the phone picture beside it: Planner done, Reviewer needing you, the four artifacts on the shelf.'),
  hitlPhone: demo('demo-hitl-phone.jpg', 'Reviewer’s question on the phone, as rows to tap',
    'Reviewer’s question in the phone app: the same rows to tap, with the reply box under them.'),
  phoneWorkspaces: demo('demo-phone-room-picker.jpg', 'The phone’s dock lists the account’s machines and their workspaces',
    'The dock over the conversation at phone width, with Release Room and Docs Site listed under Studio Mac.'),
  browserCard: demo('demo-browser-card.jpg', 'The Release notes browser open next to the crew',
    'The browser shows the demo release notes that Checker opened.'),
  docsCrew: demo('demo-new-room.jpg', 'The New Room panel offers a local workspace, a cloud sandbox or a connected device',
    'The New Room panel is open while the crew’s conversation stays in view.')
} as const satisfies Record<string, Frame>

export type DemoKey = keyof typeof DEMO

/** The alt text on a Chinese page, by file (day and night share it). */
const ALT_ZH: Readonly<Record<string, string>> = {
  'demo-hero-devices.jpg': '桌面和手机上的 Cookrew：两边各有一个智能体的问题，变成可以选择的几行',
  'demo-routing.jpg': 'Magpie 路由面板显示四种智能体工具，以及默认的 review 分组',
  'demo-crew-phone.jpg': '手机上的 Release Room：Planner 的回复，Reviewer 在等你',
  'demo-phone-shelf.jpg': '手机上的产出物列表，包括手机屏幕、主显示器、发布说明和检查清单',
  'demo-agents.jpg': '一个工作空间，四个 harness 上的四个智能体：Planner 在等你，Reviewer 工作中，Checker 已完成，Notes 休息中',
  'demo-room-picker.jpg': '桌面切换面板列出 Studio Mac 和 Build Server 上的工作空间',
  'demo-hitl-desk.jpg': 'Planner 的问题：Claude Code 等待的请求变成可以选择的几行',
  'demo-artifacts.jpg': '在团队旁打开发布检查清单便签',
  'demo-board.jpg': '在看板搜索 release，找到智能体、先前的提示词、浏览器和便签',
  'demo-devices.jpg': '桌面应用里的 Release Room：四个智能体、各自的提示和回复，以及四个产出物',
  'demo-hitl-phone.jpg': '手机上 Reviewer 的问题，可以点选的几行',
  'demo-phone-room-picker.jpg': '手机切换面板列出账号下的机器和工作空间',
  'demo-browser-card.jpg': '在团队旁打开 Checker 使用的发布说明网页',
  'demo-new-room.jpg': '新建房间面板提供本地工作空间、云沙箱和连接设备的入口'
}
const altOf = (frame: Frame): string => (currentLang() === 'zh' ? (ALT_ZH[frame.file.replace(/-night\.jpg$/, '.jpg')] ?? frame.alt) : frame.alt)

/** Where a phone takes its own framing of a figure. */
export const PHONE_MEDIA = '(max-width: 640px)'

const escAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const twinUrl = (frame: Frame, width: number): string => `${SITE_FRAMES}${frame.file.replace(/\.jpg$/, `-${width}.jpg`)}`

/**
 * A <picture>: the crop and its narrower twins with their widths (no layout shift: the size is known up front), and,
 * when the figure has one, its phone framing for narrow screens.
 */
export function frameImg(frame: Frame, options: { eager?: boolean; sizes?: string; cls?: string } = {}): string {
  const set = [...frame.twins.map((w) => `${escAttr(twinUrl(frame, w))} ${w}w`), `${escAttr(frameUrl(frame))} ${frame.width}w`].join(', ')
  const phone = frame.phone
    ? `<source media="${PHONE_MEDIA}" srcset="${escAttr(`${SITE_FRAMES}${frame.file.replace(/\.jpg$/, '-phone.jpg')}`)}" width="${frame.phone.width}" height="${frame.phone.height}">`
    : ''
  const img = `<img src="${escAttr(frameUrl(frame))}" srcset="${set}" sizes="${escAttr(options.sizes ?? '(max-width: 860px) 100vw, 60vw')}" width="${frame.width}" height="${frame.height}" alt="${escAttr(altOf(frame))}"${options.eager ? ' fetchpriority="high"' : ' loading="lazy" decoding="async"'}>`
  return `<picture${options.cls ? ` class="${options.cls}"` : ''}>${phone}${img}</picture>`
}

export function frameUrl(frame: Frame): string {
  return `${SITE_FRAMES}${frame.file}`
}

const escText = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * ONE FIGURE (owner 2026-11-18: no illustration box and no caption on a picture). What it is stays in the markup,
 * as `data-source` (illustration or composite), and its alt text says what it shows.
 */
export function figure(frame: Frame, options: { sizes?: string; eager?: boolean; cls?: string } = {}): string {
  const source = sourceOf(frame)
  const portrait = frame.height > frame.width
  const cls = `shot ${source}${portrait ? ' portrait' : ''}${options.cls ? ` ${options.cls}` : ''}${frame.maxWidth ? ' narrow' : ''}`
  const style = frame.maxWidth ? ` style="--max:${frame.maxWidth}px"` : ''
  // Day and night: the one not shown is not loaded (lazy, and display:none until the scheme or the reader's pick asks).
  const pictures = frame.night
    ? frameImg(frame, { sizes: options.sizes, eager: options.eager, cls: 'v-day' }) + frameImg(frame.night, { sizes: options.sizes, cls: 'v-night' })
    : frameImg(frame, { sizes: options.sizes, eager: options.eager })
  return `<figure class="${cls}" data-source="${source}"${style}>${pictures}</figure>`
}
