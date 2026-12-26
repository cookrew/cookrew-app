import { blockOfRecord } from '../shared/stream-turns'
import { lightBlock, type LightBlock } from '../shared/stream-light'
import type { TurnRecord } from '../shared/turn'
import type { StreamBlock } from './stream'
import type { StreamService } from './stream-service'
import type { TranscriptSource } from './transcript-source'

const OPEN_WINDOW_SIZE = 20
const OPEN_WINDOW_GRACE_MS = 75

export interface StreamOpeningWindow {
  blocks: StreamBlock[]
  total: number
}

/** Read the newest page alongside the index and tail. If it fails, the opening
 * still carries the rail and tail, and the client can page normally. */
export async function streamOpeningWindow(
  terminalId: string,
  source: TranscriptSource,
  stream: StreamService,
  history: () => Promise<TurnRecord[]>
): Promise<StreamOpeningWindow | undefined> {
  try {
    if (source === 'file') {
      const { blocks, total } = await stream.blocks(terminalId, { newest: true, limit: OPEN_WINDOW_SIZE })
      return { blocks, total }
    }
    const records = await history()
    return { blocks: records.slice(-OPEN_WINDOW_SIZE).map(blockOfRecord), total: records.length }
  } catch {
    return undefined
  }
}

/** An opening's newest turn (stream-live.ts sends the same frame). */
export interface StreamOpeningTail {
  block: StreamBlock | LightBlock<StreamBlock> | null
  final: boolean
  ordinal: number | null
  total: number
  /** Light: the newest turn is the window's last block, whose identity this is, and is not sent again. */
  held?: string
}

/** An opening as it is sent when asked light. */
interface LightOpening {
  tail: StreamOpeningTail | null
  window?: { blocks: (StreamBlock | LightBlock<StreamBlock>)[]; total: number }
}

/** The opening asked light: the steps' words left out, and the newest turn sent once. */
export function lightOpening(
  tail: { block: StreamBlock | null; final: boolean; ordinal: number | null; total: number } | null,
  window: StreamOpeningWindow | undefined
): LightOpening {
  const newest = tail?.block ?? null
  const once = newest !== null && window?.blocks.at(-1)?.id === newest.id
  // The tail's copy stands in the window: its `final` was read with it.
  const blocks = once ? [...(window?.blocks.slice(0, -1) ?? []), newest] : window?.blocks
  return {
    tail:
      tail === null || newest === null
        ? tail
        : once
          ? { ...tail, block: null, held: newest.id }
          : { ...tail, block: lightBlock(newest) },
    ...(window === undefined || blocks === undefined
      ? {}
      : { window: { blocks: blocks.map((block) => lightBlock(block)), total: window.total } })
  }
}

/** A cold document read must not hold back an otherwise ready rail and tail. */
export async function openingWindowWithinBudget(
  reading: Promise<StreamOpeningWindow | undefined> | undefined
): Promise<StreamOpeningWindow | undefined> {
  if (reading === undefined) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reading,
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), OPEN_WINDOW_GRACE_MS) })
    ])
  } finally {
    clearTimeout(timer)
  }
}
