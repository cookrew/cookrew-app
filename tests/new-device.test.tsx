import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevicePairing } from '../src/renderer/src/account/DevicePairing'
import { NewSheet, type NewSource } from '../src/renderer/src/new-thing/NewSheet'
import { deviceSources } from '../src/renderer/src/new-thing/device-sources'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createSandboxPanel, ENDING_SLOW_MS, NOTICE_MS, pendingSandboxes, removingOf, type SandboxTransport } from '../src/renderer/src/new-thing/sandbox-panel'
import { PendingSandboxTile, SandboxOrderAction, SandboxPanelLine } from '../src/renderer/src/new-thing/DeviceTiles'
import { newAtStop } from '../src/renderer/src/zoom/zoom-path'
import type { SandboxOrder } from '../src/shared/cloud'
import { SANDBOX_ORDER_WORDS as COPY } from '../src/shared/cloud-words'

const noop = (): void => undefined
const queued: SandboxOrder = {
  id: 'AAAAAAAAAAAAAAAAAAAAAA', user: 'test', provider: { account: 'cookrew-cloud', deviceId: 'host' }, name: 'Cloud sandbox', firstTask: null,
  state: 'queued', deviceId: null, error: null, createdAt: 0, endsAt: 86_400_000
}
const host = { account: 'cookrew-cloud', name: 'Solis', deviceId: 'host', official: true, online: true, sandboxes: { free: 2, capacity: 4, lifetimeMs: 86_400_000 }, models: null }
const ok = <T,>(value: T) => ({ ok: true as const, value })

afterEach(() => vi.useRealTimers())

it('uses the same entry at the matching stop on each zoom side', () => {
  for (const dir of ['agents', 'items'] as const) {
    expect(newAtStop(dir, -2, false)).toBe('device')
    expect(newAtStop(dir, -1, false)).toBe('workspace')
    expect(newAtStop(dir, -1.5, false)).toBeNull()
    expect(newAtStop(dir, -2, true)).toBeNull()
  }
})

it('shows a single New Device button in the desktop account row', () => {
  const html = renderToStaticMarkup(<DevicePairing disabled={false} />)
  expect(html).toMatch(/<button[^>]*>.*NEW DEVICE<\/button>/)
  expect(html).not.toContain('PAIR A PHONE')
})

it('offers desktop pairing and console instructions with a cloud option on both', () => {
  const consoleSources = deviceSources({ surface: 'console', username: 'test', watch: false }, host)
  const desktopSources = deviceSources({ surface: 'desktop', username: 'test', watch: true }, host)
  expect(consoleSources.map((source) => source.id)).toEqual(['cloud', 'computer', 'phone'])
  expect(desktopSources.map((source) => source.id)).toEqual(['cloud', 'computer', 'phone', 'watch'])
  expect(consoleSources[1].consequence).toContain('@test')
  expect(consoleSources[2].consequence).toContain('console.cookrew.dev')
  // One pair code for every device (pair-code.ts): the same verb, the same meta, on all three.
  expect(desktopSources.map((source) => source.primary)).toEqual(['START CLOUD SANDBOX', 'SHOW A PAIR CODE', 'SHOW A PAIR CODE', 'SHOW A PAIR CODE'])
  expect(desktopSources.slice(1).map((source) => source.meta)).toEqual(['With a pair code', 'With a pair code', 'With a pair code'])
  expect(desktopSources[2].consequence).toContain('same six words')
  expect(JSON.stringify(desktopSources)).not.toMatch(/QR/)
  expect(consoleSources[0].meta).toContain('2 of 4 free')
})

it('renders the selected source, its consequence and the disabled primary with a sentence', () => {
  const sources: NewSource[] = deviceSources({ surface: 'desktop', username: 'test', watch: false }, { ...host, sandboxes: { ...host.sandboxes, free: 0 } })
  const render = (selected: string): string => renderToStaticMarkup(<NewSheet title="New device" sources={sources} selected={selected} onSelect={noop} onCancel={noop} onPrimary={noop} />)
  const cloud = render('cloud')
  expect(cloud).toMatch(/aria-pressed="true"[^>]*>.*Cloud sandbox/)
  expect(cloud).toContain('server can read what runs in it')
  expect(cloud).toContain(COPY.full)
  expect(cloud).toMatch(/<button[^>]*disabled[^>]*>START CLOUD SANDBOX/)
  expect(render('computer')).toMatch(/<button[^>]*>SHOW A PAIR CODE/)
})

describe('cloud sandbox order progress', () => {
  it('orders, refreshes every three seconds while moving and stops when ready', async () => {
    vi.useFakeTimers()
    const joined = { ...queued, state: 'joined' as const, deviceId: 'vm' }
    const orders = vi.fn<SandboxTransport['orders']>()
      .mockResolvedValueOnce(ok([]))
      .mockResolvedValueOnce(ok([{ ...queued, state: 'starting' }]))
      .mockResolvedValueOnce(ok([joined]))
      .mockResolvedValueOnce(ok([{ ...joined, state: 'ready' }]))
    const order = vi.fn().mockResolvedValue(ok(queued))
    const panel = createSandboxPanel({ orders, order, providers: async () => ok([host]), end: async () => ok(null) })
    const stop = panel.watch()
    await panel.loadProviders()
    expect(panel.get().providers).toEqual([host])
    expect(await panel.order('host', '  Run tests  ')).toBe(true)
    expect(order).toHaveBeenCalledWith({ provider: 'host', firstTask: 'Run tests' })
    expect(pendingSandboxes(panel.get(), []).map((item) => item.state)).toEqual(['queued'])
    await vi.advanceTimersByTimeAsync(3000)
    expect(pendingSandboxes(panel.get(), []).map((item) => item.state)).toEqual(['starting'])
    await vi.advanceTimersByTimeAsync(3000)
    expect(pendingSandboxes(panel.get(), []).map((item) => item.state)).toEqual(['joined'])
    expect(pendingSandboxes(panel.get(), ['vm'])).toEqual([])
    await vi.advanceTimersByTimeAsync(9000)
    expect(orders).toHaveBeenCalledTimes(4)
    stop()
  })

  it('shows a failure as text, lets it be dismissed, and reports order refusals', async () => {
    const order = { ...queued, state: 'failed' as const, error: '\u0000<img src=x>' }
    const panel = createSandboxPanel({ orders: async () => ok([order]), providers: async () => ok([]), order: async () => ({ ok: false, why: COPY.limit }), end: async () => ok(null) })
    await panel.refresh()
    const html = renderToStaticMarkup(<PendingSandboxTile order={order} onRemove={noop} onDismiss={noop} />)
    expect(html).toContain('Failed')
    expect(html).toContain('&lt;img src=x&gt;')
    expect(html).not.toContain('<img')
    expect(html).toContain('Dismiss')
    panel.dismiss(order.id)
    expect(pendingSandboxes(panel.get(), [])).toEqual([])
    expect(await panel.order('host', '')).toBe(false)
    expect(panel.get().problem).toBe(COPY.limit)
  })
})

it('draws every card with the app’s own icons and says what each choice does', () => {
  const html = renderToStaticMarkup(<NewSheet title="New device" sources={deviceSources({ surface: 'console', username: 'test', watch: false }, host)} selected="cloud" onSelect={noop} onCancel={noop} onPrimary={noop} />)
  expect(html).not.toContain('☁')
  expect(html.match(/class="cr-icon/g)?.length).toBe(3)
  expect(html).toContain('Sign in on it, or a pair code from a desktop')
  expect(html).toContain('Sign in on the phone, or a pair code')
})

describe('the pair code, in the same dialog (PairCodePane.tsx)', () => {
  it('shows the code and where to type it, the same way for each device', async () => {
    const { PairCodeView } = await import('../src/renderer/src/new-thing/PairCodePane')
    for (const kind of ['computer', 'phone', 'watch'] as const) {
      const html = renderToStaticMarkup(<PairCodeView kind={kind} code="abcdefgh" left="9:58" after={{ kind: 'waiting' }} busy={false} onSame={noop} onNotSame={noop} onAgain={noop} onClose={noop} />)
      expect(html).toContain('ABCD-EFGH')
      expect(html).toContain('9:58 left · works once')
      expect(html).toContain(`data-pair="${kind}"`)
    }
    const phone = renderToStaticMarkup(<PairCodeView kind="phone" code="ABCD-EFGH" left="9:58" after={{ kind: 'waiting' }} busy={false} onSame={noop} onNotSame={noop} onAgain={noop} onClose={noop} />)
    expect(phone).toContain('console.cookrew.dev/pair')
  })

  it('asks for the phone’s words with Same and Not the same, and offers a new code once one ran out', async () => {
    const { PairCodeView } = await import('../src/renderer/src/new-thing/PairCodePane')
    const words = renderToStaticMarkup(
      <PairCodeView kind="phone" code="ABCD-EFGH" left="9:00" after={{ kind: 'phone-words', row: { deviceId: 'd', name: 'iPhone', words: ['one', 'two', 'three', 'four', 'five', 'six'] } }} busy={false} onSame={noop} onNotSame={noop} onAgain={noop} onClose={noop} />
    )
    expect(words).toContain('one two three four five six')
    expect(words).toContain('SAME WORDS ON THE PHONE')
    expect(words).toContain('NOT THE SAME')
    expect(words).toContain('Claimed by iPhone.')
    expect(words).not.toContain('ABCD-EFGH')
    const expired = renderToStaticMarkup(<PairCodeView kind="watch" code="ABCD-EFGH" left={null} after={{ kind: 'waiting' }} busy={false} onSame={noop} onNotSame={noop} onAgain={noop} onClose={noop} />)
    expect(expired).toContain('That code ran out.')
    expect(expired).toContain('GET A NEW CODE')
  })

  it('mints the account code for the kind asked, under the password typed', async () => {
    const { mintPairCode } = await import('../src/renderer/src/new-thing/pair-code')
    const calls: string[] = []
    const api = {
      accountJoinCode: async (current: string) => (calls.push(`computer:${current}`), ok({ code: 'AAAA-BBBB', expiresAt: 1, url: 'u' })),
      phonePairInvite: async (current: string) => (calls.push(`phone:${current}`), { ok: true as const, code: 'CCCC-DDDD', expiresAt: 2, url: 'u' }),
      watchInvite: async (current: string) => (calls.push(`watch:${current}`), { ok: true as const, code: 'EEEE-FFFF', expiresAt: 3, claims: 4 })
    }
    expect(await mintPairCode(api, 'computer', 'pw')).toEqual({ ok: true, code: 'AAAA-BBBB', expiresAt: 1, seen: 0 })
    expect(await mintPairCode(api, 'phone', 'pw')).toEqual({ ok: true, code: 'CCCC-DDDD', expiresAt: 2, seen: 0 })
    expect(await mintPairCode(api, 'watch', 'pw')).toEqual({ ok: true, code: 'EEEE-FFFF', expiresAt: 3, seen: 4 })
    expect(calls).toEqual(['computer:pw', 'phone:pw', 'watch:pw'])
    expect(await mintPairCode({ phonePairInvite: async () => ({ ok: false as const, reason: 'bad_credentials' }) }, 'phone', 'x')).toEqual({ ok: false, message: "That password isn't right." })
  })
})

describe('an ended sandbox leaves the list, and Remove shows its work', () => {
  const ready: SandboxOrder = { ...queued, name: 'Sandbox 1', state: 'ready', deviceId: 'vm' }
  const ending: SandboxOrder = { ...ready, state: 'ending' }
  const ended: SandboxOrder = { ...ready, state: 'ended' }
  const line = (panel: ReturnType<typeof createSandboxPanel>): string => {
    const { problem, slow, notice } = panel.get()
    return renderToStaticMarkup(<SandboxPanelLine problem={problem} slow={slow} notice={notice} />)
  }

  it('never holds an ended order: no row, no pending tile, on a refresh or an answer', async () => {
    const failed = { ...queued, id: 'BBBBBBBBBBBBBBBBBBBBBB', state: 'failed' as const, error: 'No room on the server.' }
    const panel = createSandboxPanel({ orders: async () => ok([ended, failed]), providers: async () => ok([]), order: async () => ok(queued), end: async () => ok(null) })
    await panel.refresh()
    expect(panel.get().orders.map((one) => one.state)).toEqual(['failed'])
    expect(pendingSandboxes(panel.get(), []).map((one) => one.state)).toEqual(['failed'])
    // A state handed in from anywhere still never lists one.
    expect(pendingSandboxes({ orders: [ended], dismissed: [] }, [])).toEqual([])
    // A failed order keeps its sentence and Dismiss.
    const tile = renderToStaticMarkup(<PendingSandboxTile order={failed} onRemove={noop} onDismiss={noop} />)
    expect(tile).toContain('No room on the server.')
    expect(tile).toContain('Dismiss')
  })

  it('says REMOVING… while sent, ENDING once answered, then “Sandbox 1 ended.” once when the list drops it', async () => {
    vi.useFakeTimers()
    let answer: (value: ReturnType<typeof ok<SandboxOrder>>) => void = noop
    const end = vi.fn(() => new Promise<ReturnType<typeof ok<SandboxOrder>>>((resolve) => { answer = resolve }))
    const orders = vi.fn<SandboxTransport['orders']>().mockResolvedValueOnce(ok([ready])).mockResolvedValue(ok([ended]))
    const fleet = vi.fn()
    const panel = createSandboxPanel({ orders, providers: async () => ok([]), order: async () => ok(queued), end }, fleet)
    const stop = panel.watch()
    await vi.advanceTimersByTimeAsync(0)
    const pressed = panel.end(ready.id)
    expect(removingOf(panel.get(), ready.id)).toBe(true)
    expect(renderToStaticMarkup(<SandboxOrderAction order={ready} removing onRemove={noop} />)).toMatch(/disabled=""[^>]*>Removing…</)
    answer(ok(ending))
    expect(await pressed).toBe(true)
    // The row stays, its words ENDING, until a read of the list no longer has it.
    expect(pendingSandboxes(panel.get(), []).map((one) => one.state)).toEqual(['ending'])
    expect(renderToStaticMarkup(<PendingSandboxTile order={panel.get().orders[0]} onRemove={noop} onDismiss={noop} />)).toContain('Ending')
    expect(panel.get().notice).toBeNull()
    await vi.advanceTimersByTimeAsync(3000)
    expect(panel.get().orders).toEqual([])
    expect(line(panel)).toBe('<p class="zv-sandbox-problem zv-sandbox-notice" role="status">Sandbox 1 ended.</p>')
    expect(fleet).toHaveBeenCalled()
    // Once: it goes, and a later read of the same ended order does not bring it back.
    await vi.advanceTimersByTimeAsync(NOTICE_MS)
    expect(panel.get().notice).toBeNull()
    await panel.refresh()
    expect(panel.get().notice).toBeNull()
    expect(end).toHaveBeenCalledTimes(1)
    stop()
  })

  it('an order already ended before the press says so and reads the list again at once', async () => {
    const orders = vi.fn<SandboxTransport['orders']>().mockResolvedValueOnce(ok([ready])).mockResolvedValue(ok([ended]))
    const panel = createSandboxPanel({ orders, providers: async () => ok([]), order: async () => ok(queued), end: async () => ok(null) })
    await panel.refresh()
    expect(await panel.end(ready.id)).toBe(true)
    expect(panel.get().notice).toBe('Sandbox 1 had already ended.')
    await vi.waitFor(() => expect(orders).toHaveBeenCalledTimes(2))
    expect(panel.get().orders).toEqual([])
    expect(panel.get().notice).toBe('Sandbox 1 had already ended.')
  })

  it('an order still ending after five minutes says the registry will end it, and nothing is sent again', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const end = vi.fn(async () => ok(ending))
    const orders = vi.fn<SandboxTransport['orders']>().mockResolvedValue(ok([ending]))
    const panel = createSandboxPanel({ orders, providers: async () => ok([]), order: async () => ok(queued), end })
    const stop = panel.watch()
    await vi.advanceTimersByTimeAsync(ENDING_SLOW_MS - 3000)
    expect(panel.get().slow).toBeNull()
    expect(line(panel)).toBe('')
    await vi.advanceTimersByTimeAsync(6000)
    expect(line(panel)).toBe('<p class="zv-sandbox-problem zv-sandbox-notice" role="status">Sending the sandbox its stop is taking a while; it will end without you.</p>')
    // No loop: no end is sent, and the list is read far less often from here.
    const reads = orders.mock.calls.length
    await vi.advanceTimersByTimeAsync(29_000)
    expect(orders.mock.calls.length).toBe(reads)
    expect(end).not.toHaveBeenCalled()
    // A refusal still outranks it.
    expect(renderToStaticMarkup(<SandboxPanelLine problem="No." slow={panel.get().slow} notice={null} />)).toBe('<p class="zv-sandbox-problem" role="alert">No.</p>')
    stop()
  })

  it('both ends list from the one panel and say its one line', () => {
    const read = (file: string): string => readFileSync(path.join(__dirname, '..', 'src/renderer/src', file), 'utf8')
    for (const file of ['new-thing/DesktopDeviceCreation.tsx', 'console/ConsoleDeviceCanvas.tsx']) {
      const text = read(file)
      expect(text).toContain('pendingSandboxes(state')
      expect(text).toContain('removing={removingOf(state, order.id)}')
      expect(text).toMatch(/<SandboxPanelLine problem=\{state\.problem\} slow=\{state\.slow\} notice=\{state\.notice\} \/>/)
    }
    expect(read('zoom/ZoomView.tsx')).toContain('{addingDevice && deviceCreation.line}')
  })
})
