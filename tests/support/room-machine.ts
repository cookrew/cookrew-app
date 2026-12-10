import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { createCanvasBridge, loopbackDialer } from '../../src/main/canvas-bridge'
import { createCanvasLink, type CanvasLink } from '../../src/main/canvas-link'
import { respondJson } from '../../src/main/mobile-http'
import { takeRelayDevice } from '../../src/main/relay-device'
import { createRoomHost } from '../../src/main/room/room-host'
import { ROOM_COLLAB_ACK } from '../../src/main/room/room-collab'
import { handleGuestRequest, type RoomDoor } from '../../src/main/room/routes'
import { createV2CallTokenVerifier, v2KeysOverHttp } from '../../src/main/v2-call-token'
import type { CanvasNode, NoteNodeData } from '../../src/shared/model'
import type { RoomMessage } from '../../src/shared/room'
import type { MemberBrowse } from '../../src/shared/room-cards'
import { browser, note, terminal } from '../fleet-fixture'

/**
 * A SANDBOX WITH A ROOM, FOR THE CONSOLE'S MEMBER (owner 2026-12-05), as the
 * console meets it through the relay. WHAT IS REAL: the line it holds to the
 * registry and the bridge (main/canvas-link.ts, canvas-bridge.ts), the room's
 * whole door (main/room/room-host.ts: the guest gate checking each pass against
 * the registry's own keys, the member list read from the registry row, the
 * room's log, its agent's turn-taking, collaboration, its cards and grants),
 * and the guest-only request handling a Mac mounts first (routes.ts ·
 * handleGuestRequest). WHAT IS A FIXTURE: the agent's words (a fixed reply),
 * the canvas (a note and two browsers, invented) and each browser's picture.
 */

export const AGENT_CARD = 'c-agent'
export const NOTE_CARD = 'n-plan'
/** A browser the owner made: a member watches it. */
export const OWNER_BROWSER = 'b-docs'
/** A browser the member made: the member uses it. */
export const MEMBER_BROWSER = 'b-shared'

export interface RoomMachineOptions {
  readonly registry: string
  /** The sandbox's account, and this sandbox's device id and session on it. */
  readonly owner: string
  readonly deviceId: string
  readonly token: string
  /** Who made the second browser (a member): it is theirs to use. */
  readonly memberBrowserBy: string
}

export interface RoomMachine {
  readonly deviceId: string
  /** The room's log, oldest first: what the owner's own CHAT reads. */
  log(): readonly RoomMessage[]
  /** What the agent was asked, in order (asker, words). */
  readonly asked: readonly { readonly by: string; readonly prompt: string }[]
  /** What a member did to a browser. */
  readonly browsed: readonly { readonly cardId: string; readonly action: MemberBrowse }[]
  /** A note's words now. */
  noteText(id: string): string | null
  notes(): readonly string[]
  /** The owner's collaboration switch, as the owner's sheet turns it. */
  collab(on: boolean): Promise<void>
  /** The owner says a line in the room (their own CHAT). */
  ownerSays(text: string): void
  online(): Promise<void>
  offline(): Promise<void>
  close(): Promise<void>
}

/** A picture of a page: a small PNG of one colour, made here (no file, no browser). */
function png(width: number, height: number, rgb: readonly [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (bytes: Buffer): number => {
    let c = 0xffffffff
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc(body))
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [...rgb]).flat())])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

export async function startRoomMachine(options: RoomMachineOptions): Promise<RoomMachine> {
  const base = mkdtempSync(path.join(tmpdir(), 'cookrew-room-machine-'))
  const bootDir = path.join(base, 'boot')
  const cookrewDir = path.join(base, 'cookrew')
  mkdirSync(bootDir, { recursive: true })
  mkdirSync(cookrewDir, { recursive: true })
  const ORDER = { orderId: 'order-invented-1', account: options.owner }
  writeFileSync(
    path.join(bootDir, 'boot.json'),
    JSON.stringify({ name: 'main', host: { deviceId: 'host-invented', name: 'Invented host' }, workspace: { name: 'main', dir: '/work/main' }, agent: { preset: 'claude', name: 'claude' }, cloud: ORDER })
  )
  writeFileSync(path.join(bootDir, 'state.json'), JSON.stringify({ step: 'ready', at: Date.now(), deviceId: options.deviceId, workspaceId: 'w-main', cardId: AGENT_CARD }))

  let nodes: CanvasNode[] = [
    terminal(AGENT_CARD, 'claude', 'claude', { cwd: '/work/main' }),
    note(NOTE_CARD, '# Plan\n\nShip the console Room.'),
    browser(OWNER_BROWSER, 'Docs', ['https://example.com/docs']),
    { ...browser(MEMBER_BROWSER, 'Shared page', ['https://example.com/']), createdBy: options.memberBrowserBy } as CanvasNode
  ]
  const asked: { by: string; prompt: string }[] = []
  const browsed: { cardId: string; action: MemberBrowse }[] = []
  const pictures: Record<string, Buffer> = { [OWNER_BROWSER]: png(320, 200, [70, 110, 190]), [MEMBER_BROWSER]: png(320, 200, [60, 160, 90]) }

  const registryJson = async (route: string, signal?: AbortSignal): Promise<{ status: number; body: unknown }> => {
    const answer = await fetch(`${options.registry}${route}`, { headers: { authorization: `Bearer ${options.token}` }, ...(signal ? { signal } : {}) })
    return { status: answer.status, body: await answer.json().catch(() => null) }
  }
  const sandboxRow = async (signal: AbortSignal): Promise<{ guests?: unknown; roomState?: unknown } | null> => {
    // The account's profile, as a sandbox's Cookrew reads its own row (account-v2.ts · devices).
    const read = await registryJson('/v2/me', signal)
    if (read.status !== 200) throw new Error(`the registry would not say this sandbox's account: ${read.status}`)
    const rows = ((read.body as { devices?: unknown[] } | null)?.devices ?? []) as { id?: string; sandbox?: { guests?: unknown; roomState?: unknown } }[]
    return rows.find((row) => row.id === options.deviceId)?.sandbox ?? null
  }
  const verifier = createV2CallTokenVerifier({ keys: v2KeysOverHttp(options.registry) })
  const account = { username: options.owner, deviceId: options.deviceId }

  const door: RoomDoor | null = createRoomHost({
    bootDir,
    cookrewDir,
    account: () => account,
    guestsOf: async (_id, signal) => {
      const row = await sandboxRow(signal).catch(() => null)
      return row === null ? null : Array.isArray(row.guests) ? row.guests.filter((one): one is string => typeof one === 'string') : []
    },
    stateOf: async (_id, signal) => {
      const row = await sandboxRow(signal)
      return row?.roomState === 'open' || row?.roomState === 'ended' ? row.roomState : null
    },
    verifyGuest: async (pass) => verifier.guest?.(pass) ?? null,
    // The registry's Cookrew Cloud mark is a hosted order's; this invented sandbox is taken as that one.
    hostedOf: async () => 'verified',
    cardNamed: () => AGENT_CARD,
    ask: async (_cardId, prompt, asker) => {
      asked.push({ by: asker.username, prompt })
      return `Hello @${asker.username}: I read the plan note and the console Room is ready.`
    },
    cardStatus: () => 'idle',
    cardExists: (id) => id === AGENT_CARD,
    cards: {
      canvasOf: () => ({ workspaceId: 'w-main', workspace: 'main', nodes }),
      thumb: async (id) => (pictures[id] ? { data: pictures[id], type: 'image/png', at: 1 } : null),
      writeNote: (id, content, author) => {
        const found = nodes.find((node) => node.id === id && node.kind === 'note')
        if (found === undefined) return null
        const next = { ...found, content, author } as NoteNodeData
        nodes = nodes.map((node) => (node.id === id ? next : node))
        return next
      },
      createNote: (_ws, content, author) => {
        const made = { ...note(`n-${nodes.length}`, content), author } as NoteNodeData
        nodes = [...nodes, made]
        return made
      },
      browse: async (card, action) => {
        browsed.push({ cardId: card.id, action })
        return 'done'
      }
    }
  })
  if (door === null) throw new Error('the room machine made no room: its boot file was not read')

  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://machine.invalid')
    const bridged = takeRelayDevice(request)
    void handleGuestRequest(request, response, url, { door, bridgedDeviceId: bridged?.deviceId ?? null })
      .then((handled) => {
        // A member's canvas read admitted (handled is the workspace to scope it to): this machine keeps no canvas to answer it.
        if (handled !== true) respondJson(response, 404, { error: 'this room machine answers its room and nothing else' })
      })
      .catch((error: unknown) => {
        if (!response.headersSent) respondJson(response, 500, { error: error instanceof Error ? error.message : 'room machine failed' })
        else response.destroy()
      })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port

  let link: CanvasLink | null = null
  const online = async (): Promise<void> => {
    if (link !== null) return
    const made = createCanvasLink({ origin: () => options.registry, credential: () => ({ token: options.token, deviceId: options.deviceId }) })
    const bridge = createCanvasBridge({ send: (line) => made.send(line), dial: loopbackDialer(port) })
    made.onFrame(bridge.frame)
    made.onDrop(bridge.reset)
    made.start()
    link = made
    const deadline = Date.now() + 8000
    while (!made.held()) {
      if (Date.now() > deadline) throw new Error('the room machine never held its line to the registry')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const offline = async (): Promise<void> => {
    link?.stop()
    link = null
  }

  return {
    deviceId: options.deviceId,
    log: () => door.service.messages(0, 1000),
    asked,
    browsed,
    noteText: (id) => {
      const found = nodes.find((node) => node.id === id)
      return found?.kind === 'note' ? found.content : null
    },
    notes: () => nodes.filter((node) => node.kind === 'note').map((node) => node.id),
    collab: async (on) => {
      const set = await door.service.setCollab(on, options.owner, ROOM_COLLAB_ACK)
      if (!set.ok) throw new Error(`collaboration could not be turned ${on ? 'on' : 'off'}: ${set.error}`)
    },
    ownerSays: (text) => {
      const said = door.service.post({ username: options.owner, role: 'owner' }, text)
      if (!said.ok) throw new Error(`the owner's line was refused: ${said.error}`)
    },
    online,
    offline,
    close: async () => {
      await offline()
      await new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
      rmSync(base, { recursive: true, force: true })
    }
  }
}
