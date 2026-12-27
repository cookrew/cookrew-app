import { hashToken, type AdmittedDevice } from './admitted-devices'

/**
 * WHOSE KEY EACH OPEN ANSWER WAS ASKED FOR WITH. A key is checked as a request comes in; a stream (the
 * events, a terminal, a live view) then stays open for hours and nothing asks again, so a device
 * taken out went on being fed until it left by itself. Every answer and every socket the companion's
 * server opens is noted here with the key it came with, while it is open, and those of a device
 * whose admission is gone are cut (admitted-devices.ts · gone).
 *
 * Kept by the key and not by the device: looking the device up would read the admitted file once more
 * for every request there is. The key is compared as the row keeps it, by its hash, when one goes.
 */
interface Open {
  destroy(): unknown
  once(event: 'close', listener: () => void): unknown
}

const open = new Map<Open, string>()

export function openedWith(key: string | null, answer: Open): void {
  if (key === null || key.length === 0) return
  open.set(answer, key)
  answer.once('close', () => void open.delete(answer))
}

/** Cuts what these devices hold open. How many were cut. */
export function cutOpenOf(devices: readonly Pick<AdmittedDevice, 'tokenHash'>[]): number {
  const gone = new Set(devices.flatMap((device) => (device.tokenHash ? [device.tokenHash] : [])))
  if (gone.size === 0) return 0
  const theirs = [...open].filter(([, key]) => gone.has(hashToken(key))).map(([answer]) => answer)
  for (const answer of theirs) answer.destroy()
  return theirs.length
}
