/**
 * The phone's whole layout run on a real page (layout-phone-real-chrome.integration.test.ts): the real socket to
 * the Mac's route, the real WebGL view in #stage, the real finger and keyboard on its canvas. A test drives it with
 * CDP touch/text like a person, and reads back the phase, the stats (timed on this page's own clock) and the canvas.
 */
import type { LayoutPhase } from '../../src/renderer/src/layout/layout-phase'
import type { LayoutSocket } from '../../src/renderer/src/layout/layout-run'
import { startLayoutRun, type LayoutRun } from '../../src/renderer/src/layout/layout-run'

let run: LayoutRun | null = null
let phase: LayoutPhase = { kind: 'loading' }
const phases: string[] = []
let wire = 0
let closed = 0
let injected: LayoutSocket | null = null
let sent: string[] = []
let releaseInflate: (() => void) | null = null

Object.assign(window, {
  layout: {
    start(browserId: string, token: string, synthetic = false): void {
      sent = []
      const wsBase = location.origin.replace(/^http/, 'ws')
      run = startLayoutRun({
        browserId,
        container: document.getElementById('stage') as HTMLElement,
        openSocket: (path) => {
          if (synthetic) return (injected = { readyState: 1, onmessage: null, onclose: null, onerror: null, send: (text) => { sent.push(text) }, close: () => {} })
          const socket = new WebSocket(`${wsBase}${path}${path.includes('?') ? '&' : '?'}token=${token}`)
          socket.addEventListener('message', (event) => void (wire += String(event.data).length))
          return socket as unknown as LayoutSocket
        },
        onPhase: (next) => {
          phase = next
          phases.push(next.kind === 'picture' ? `picture:${next.reason}` : next.kind)
        },
        onLineClosed: () => void (closed += 1)
      })
    },
    inject(...messages: readonly unknown[]): void {
      for (const message of messages) injected?.onmessage?.({ data: JSON.stringify(message) })
    },
    holdInflate(): void {
      const Native = globalThis.DecompressionStream
      const gate = new Promise<void>((resolve) => {
        releaseInflate = () => {
          globalThis.DecompressionStream = Native
          resolve()
        }
      })
      globalThis.DecompressionStream = class extends Native {
        constructor(format: CompressionFormat) {
          super(format)
          const readable = this.readable.pipeThrough(new TransformStream({
            async transform(bytes, controller) {
              await gate
              controller.enqueue(bytes)
            }
          }))
          Object.defineProperty(this, 'readable', { value: readable })
        }
      }
    },
    releaseInflate(): void {
      releaseInflate?.()
    },
    stop(): void {
      run?.stop()
    },
    sent: (): string[] => sent,
    phase: (): LayoutPhase => phase,
    phases: (): string[] => phases,
    wire: (): number => wire,
    closed: (): number => closed,
    stats(): unknown {
      const view = run?.view()
      return { ...run?.marks.stats, scrollY: view?.scrollY ?? 0, zoom: view?.zoom ?? 0, renderer: view?.renderer?.stats ?? null, keyboard: document.activeElement?.tagName ?? null }
    },
    /** The text runs of the list on screen. */
    texts(): string[] {
      return (run?.view()?.list?.e ?? []).flatMap((e) => e.o.filter((op) => op[0] === 6).map((op) => String(op[5])))
    },
    /** The box (document CSS px) of the first text run equal to `text`. */
    boxOf(text: string): number[] | null {
      const op = (run?.view()?.list?.e ?? []).flatMap((e) => e.o).find((o) => o[0] === 6 && o[5] === text)
      return op ? [Number(op[1]), Number(op[2]), Number(op[3]), Number(op[4])] : null
    },
    boxOfHint(hint: 'd' | 't'): number[] | null {
      const entry = (run?.view()?.list?.e ?? []).find((e) => e.h === hint)
      const op = entry?.o[0]
      return op ? [Number(op[1]), Number(op[2]), Number(op[3]), Number(op[4])] : null
    },
    scrollTo(y: number): number {
      return run?.view()?.scrollTo(y) ?? 0
    },
    /** The canvas as a PNG (base64), after a synchronous full draw. */
    snapshotPng(): string {
      run?.view()?.drawNow()
      const canvas = document.querySelector<HTMLCanvasElement>('#stage canvas')
      return canvas ? canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '') : ''
    }
  }
})
