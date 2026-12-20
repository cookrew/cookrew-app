/**
 * THE GUEST, PUT IN PLACE (machine-guest.ts is the door; this hangs it).
 *
 *   before `ready`   the guest's scheme is a page origin of its own, with fetch and
 *                    streams (protocol.registerSchemesAsPrivileged)
 *   at `ready`       the scheme is served in the guest's session, and only there
 *   per window       a <webview> in the guest's session gets the guest's preload,
 *                    set here and never by the page; a guest address anywhere else
 *                    is refused (will-attach-webview). Once attached it stays on its
 *                    own machine's page: a link elsewhere opens in the system browser
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { brotliDecompress } from 'node:zlib'
import { protocol, session } from 'electron'
import { MACHINE_GUEST_PARTITION, MACHINE_GUEST_SCHEME } from '../shared/machine-guest'
import {
  MACHINE_GUEST_PRIVILEGES,
  builtAssetPath,
  createMachineGuestDoor,
  mimeOf,
  type GuestAsset,
  type MachineGuestDeps,
  type MachineGuestDoor
} from './machine-guest'

const unbrotli = promisify(brotliDecompress)

/** Before the app is ready, once. */
export function registerMachineGuestScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: MACHINE_GUEST_SCHEME, privileges: { ...MACHINE_GUEST_PRIVILEGES } }])
}

/** The machine's own page's files (out/lan-page, scripts/lan-page-build.mjs): the wasm app's web build. */
export function guestAssets(pageDir: string): MachineGuestDeps['asset'] {
  return async (pathname): Promise<GuestAsset | null> => {
    const file = builtAssetPath(pageDir, pathname)
    if (file === null) return null
    try {
      // The wasm parts ship only brotli-packed (scripts/console-wasm.mjs · lan).
      const bytes = file.endsWith('.wasm') && existsSync(`${file}.br`) ? await unbrotli(await readFile(`${file}.br`)) : await readFile(file)
      return { body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, type: mimeOf(file) }
    } catch {
      return null
    }
  }
}

/** At `ready`: the guest's session serves the guest's scheme. The door is handed back so main can cut it. */
export function installMachineGuest(deps: MachineGuestDeps): MachineGuestDoor {
  const door = createMachineGuestDoor(deps)
  session.fromPartition(MACHINE_GUEST_PARTITION).protocol.handle(MACHINE_GUEST_SCHEME, door.handle)
  return door
}

