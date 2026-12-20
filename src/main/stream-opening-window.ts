import { blockOfRecord } from '../shared/stream-turns'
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
