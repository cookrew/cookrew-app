import { readFileSync } from 'node:fs'
import { writeFileAtomic } from '../atomic-file'

/**
 * WHICH MICROVM AND WHICH DEVICE EACH COOKREW CLOUD ORDER CAME TO, on the
 * provider (main/cloud/provider-host.ts). Not the only record: every order's
 * microVM carries its order id in its E2B metadata, so a restart that lost this
 * file still finds them (provider-host.ts · reconcile). What it adds is when
 * the host took the order, and the device the registry said it joined as.
 *
 * On disk: ~/.cookrew/cloud-orders.json, 0600, `{ orderId: OrderRecord }`. No
 * code, pass or key is ever in it.
 */

export const ORDER_LEDGER_FILE = 'cloud-orders.json'

export interface OrderRecord {
  readonly sandboxId: string | null
  readonly deviceId: string | null
  /** When this host took the order (moved it to starting, or found it after a restart). */
  readonly at: number
}

export interface OrderLedger {
  get(orderId: string): OrderRecord | null
  put(orderId: string, record: OrderRecord): void
  forget(orderId: string): void
  all(): Readonly<Record<string, OrderRecord>>
}

type Book = Readonly<Record<string, OrderRecord>>

const word = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 128 ? v : null)

const bookOf = (raw: unknown): Book => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw).flatMap(([id, rec]): [string, OrderRecord][] => {
      if (typeof rec !== 'object' || rec === null) return []
      const r = rec as Record<string, unknown>
      return typeof r.at === 'number' && Number.isFinite(r.at) ? [[id, { sandboxId: word(r.sandboxId), deviceId: word(r.deviceId), at: r.at }]] : []
    })
  )
}

function ledgerOver(read: () => Book, write: (book: Book) => void): OrderLedger {
  return {
    get: (orderId) => read()[orderId] ?? null,
    put: (orderId, record) => write({ ...read(), [orderId]: record }),
    forget: (orderId) => {
      const book = read()
      if (book[orderId] === undefined) return
      write(Object.fromEntries(Object.entries(book).filter(([id]) => id !== orderId)))
    },
    all: () => read()
  }
}

export function memoryOrderLedger(): OrderLedger {
  let book: Book = {}
  return ledgerOver(() => book, (next) => {
    book = next
  })
}

export function fileOrderLedger(file: string): OrderLedger {
  const read = (): Book => {
    try {
      return bookOf(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      return {}
    }
  }
  return ledgerOver(read, (book) => writeFileAtomic(file, `${JSON.stringify(book)}\n`))
}
