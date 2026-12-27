import { hashToken, type AdmittedDevice } from './admitted-devices'

/**
 * WHOSE KEY EACH OPEN ANSWER WAS ASKED FOR WITH. A key is checked as a request comes in; a stream (the
 * events, a terminal, a live view) then stays open for hours and nothing asks again, so a device
 * taken out went on being fed until it left by itself. Every answer and every socket the companion's
 * server opens is noted here with the key it came with, while it is open, and those of a device
 * whose admission is gone are cut (admitted-devices.ts · gone).
 *
 * Kept by credential hash, as the admission row keeps it. No credential value or extra disk read.
 */
interface Open {
  destroy(): unknown
  once(event: 'close', listener: () => void): unknown
}

const open = new Map<Open, string>()

export function openedWith(key: string | null, answer: Open): void {
  if (key === null || key.length === 0) return
  open.set(answer, hashToken(key))
  answer.once('close', () => void open.delete(answer))
}

/** Cuts what these devices hold open. How many were cut. */
export function cutOpenOf(devices: readonly Pick<AdmittedDevice, 'tokenHash'>[]): number {
  const gone = new Set(devices.flatMap((device) => (device.tokenHash ? [device.tokenHash] : [])))
  if (gone.size === 0) return 0
  let cut = 0
  for (const [answer, keyHash] of open) {
    if (!gone.has(keyHash)) continue
    open.delete(answer)
    answer.destroy()
    cut += 1
  }
  return cut
}

/** Cuts what was opened with the root credential when it rotates. */
export function cutOpenWith(key: string | null): void {
  if (key !== null) cutOpenOf([{ tokenHash: hashToken(key) }])
}
