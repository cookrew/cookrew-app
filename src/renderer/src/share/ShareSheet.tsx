// SHARE AS A PICTURE: the sheet (owner 2026-12-02, after Smartisan Notes).
//
// Pick the turns on the left, see the very picture that will be sent on the
// right, pick a paper, send. The preview is the PNG itself, not the DOM it is
// drawn from: what you approve is what lands in the chat. It is drawn ahead
// of the button, so a phone's share sheet opens inside the tap that asked
// for it (the Web Share API refuses one that comes after a long wait).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { TraceBlock } from '../../../shared/trace-blocks'
import type { StreamPager } from '../stream/stream-pager'
import type { CheckpointRow } from '../stream/stream-rows'
import { SharePoster } from './SharePoster'
import { rasterizePoster, type PosterImage } from './poster-raster'
import {
  POSTER_THEMES,
  POSTER_THEME_LABEL,
  openingTurn,
  pickTurn,
  posterDate,
  posterFileName,
  posterTurnOf,
  turnRangeLabel,
  type PosterTheme
} from './poster-model'
import {
  POSTER_ACTION_LABEL,
  deliverPoster,
  posterActions,
  readPosterSurface,
  type PosterAction
} from './poster-deliver'
import './share-sheet.css'

const THEME_KEY = 'cookrew.poster.theme'
const PATHS_KEY = 'cookrew.poster.hidePaths'
/** Blocks fetched around a missing turn: enough that a run of picks is one read. */
const FETCH_WINDOW = 20
/** Quiet time after a change before the picture is drawn again. */
const REDRAW_MS = 180

export interface ShareSheetProps {
  terminalId: string
  agentName: string
  harness: string
  rows: readonly CheckpointRow[]
  pager: StreamPager
  /** The open turn as the stream last pushed it: fresher than any page. */
  liveTail: TraceBlock | null
  /** The turn on screen when the sheet was opened. */
  inView: number | null
  onClose: () => void
}

function readTheme(): PosterTheme {
  try {
    const held = localStorage.getItem(THEME_KEY)
    return (POSTER_THEMES as readonly string[]).includes(held ?? '') ? (held as PosterTheme) : 'paper'
  } catch {
    return 'paper'
  }
}

function readHidePaths(): boolean {
  try {
    return localStorage.getItem(PATHS_KEY) !== 'false'
  } catch {
    return true
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // A private window keeps no settings; the sheet still works.
  }
}

/** The blocks for the picked turns, read through the card's own pager. */
function usePickedBlocks(
  pager: StreamPager,
  liveTail: TraceBlock | null,
  picked: readonly number[]
): { blocks: ReadonlyMap<number, TraceBlock>; loading: boolean; failure: string | null } {
  const [blocks, setBlocks] = useState<ReadonlyMap<number, TraceBlock>>(new Map())
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    // Read the committed map, not a ref written during render: a render that is
    // abandoned must not leave the sheet thinking it already holds a turn.
    const missing = picked.filter((index) => !blocks.has(index))
    if (missing.length === 0) {
      setLoading(false)
      setFailure(null)
      return
    }
    let alive = true
    setLoading(true)
    setFailure(null)
    void (async () => {
      const found = new Map(blocks)
      try {
        for (const index of missing) {
          if (found.has(index)) continue
          const page = await pager.around(index, FETCH_WINDOW)
          for (const block of page.blocks) found.set(block.index, block)
        }
        if (!alive) return
        // Nothing new AND still missing means the pager does not hold it; say so
        // and stop. Setting the same map back would re-run this effect for ever.
        const stillMissing = picked.some((index) => !found.has(index))
        if (found.size === blocks.size && stillMissing) {
          setFailure(`T${picked.find((index) => !found.has(index))} is not in this card's history.`)
          return
        }
        setBlocks(found)
      } catch (error) {
        console.error('Share sheet could not read the turns:', error)
        if (alive) setFailure('The turns could not be read. Close and try again.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [pager, picked, blocks])

  // The open turn grows while you look; the pushed tail is the newest copy of it.
  const merged = useMemo(() => {
    if (liveTail === null || !blocks.has(liveTail.index)) return blocks
    return new Map(blocks).set(liveTail.index, liveTail)
  }, [blocks, liveTail])
  return { blocks: merged, loading, failure }
}

export function ShareSheet(props: ShareSheetProps): React.JSX.Element {
  return createPortal(<ShareSheetBody {...props} />, document.body)
}

function ShareSheetBody({
  agentName,
  harness,
  rows,
  pager,
  liveTail,
  inView,
  onClose
}: ShareSheetProps): React.JSX.Element {
  const order = useMemo(() => rows.map((row) => row.index), [rows])
  const [picked, setPicked] = useState<number[]>(() => {
    const first = openingTurn(order, inView)
    return first === null ? [] : [first]
  })
  const [anchor, setAnchor] = useState<number | null>(picked[0] ?? null)
  const [theme, setTheme] = useState<PosterTheme>(readTheme)
  const [hidePaths, setHidePaths] = useState(readHidePaths)
  const { blocks, loading, failure } = usePickedBlocks(pager, liveTail, picked)
  const [drawn, setDrawn] = useState<(PosterImage & { url: string; signature: string; picked: number[] }) | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [drawError, setDrawError] = useState<string | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState<PosterAction | null>(null)
  const posterRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const surface = useMemo(readPosterSurface, [])
  const actions = useMemo(() => posterActions(surface), [surface])
  const date = useMemo(() => posterDate(Date.now()), [])

  const turns = useMemo(
    () =>
      picked
        .map((index) => blocks.get(index))
        .filter((block): block is TraceBlock => block !== undefined)
        .map((block) => posterTurnOf(block, { hidePaths })),
    [picked, blocks, hidePaths]
  )
  const ready = turns.length > 0 && turns.length === picked.length
  /**
   * WHAT THE PICTURE WAS DRAWN FROM. A pick, a paper or the hide-paths switch
   * changes this, and the old picture stops being sendable the moment it does:
   * sending the picture of a turn you just deselected — with a file name for
   * the new picks — is the one mistake this sheet must not make.
   */
  const signature = useMemo(
    () => JSON.stringify({ picked, theme, hidePaths, agentName, harness, turns }),
    [picked, theme, hidePaths, agentName, harness, turns]
  )
  const upToDate = drawn !== null && drawn.signature === signature

  // Draw the picture again a moment after the last change; a newer change wins.
  useEffect(() => {
    if (!ready) return
    let alive = true
    setDrawing(true)
    const timer = setTimeout(() => {
      const node = posterRef.current
      if (!node) {
        // No poster to draw: do not leave the actions disabled for ever.
        setDrawing(false)
        return
      }
      rasterizePoster(node)
        .then((image) => {
          if (!alive) return
          setDrawError(null)
          setDrawn((prev) => {
            if (prev) URL.revokeObjectURL(prev.url)
            return { ...image, url: URL.createObjectURL(image.blob), signature, picked: [...picked] }
          })
        })
        .catch((error: unknown) => {
          if (!alive) return
          console.error('Poster could not be drawn:', error)
          setDrawError(error instanceof Error ? error.message : 'The picture could not be drawn.')
        })
        .finally(() => {
          if (alive) setDrawing(false)
        })
    }, REDRAW_MS)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [ready, signature])

  // The last picture's object URL goes with the sheet.
  const drawnRef = useRef(drawn)
  drawnRef.current = drawn
  useEffect(() => () => {
    if (drawnRef.current) URL.revokeObjectURL(drawnRef.current.url)
  }, [])

  // Keys belong to the sheet while it is open, not to the terminal under it;
  // closing hands the keyboard back to the control that opened it.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sheetRef.current?.focus()
    return () => before?.focus()
  }, [])

  // Open on the turn you were reading, not at the top of a long list.
  useLayoutEffect(() => {
    const first = picked[0]
    if (first === undefined) return
    listRef.current?.querySelector(`[data-turn="${first}"]`)?.scrollIntoView({ block: 'center' })
    // Only on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const send = useCallback(
    async (action: PosterAction) => {
      // Only the picture drawn FROM what is on screen now may leave.
      if (drawn === null || !upToDate || drawing || busy) return
      setBusy(action)
      setStatus(null)
      const outcome = await deliverPoster(action, drawn.blob, posterFileName(agentName, drawn.picked))
      setBusy(null)
      if (outcome.message) setStatus({ ok: outcome.ok, text: outcome.message })
    },
    [drawn, upToDate, drawing, busy, agentName]
  )

  const onKeyDown = (event: React.KeyboardEvent): void => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    const copyKey = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c'
    if (copyKey && actions.includes('copy') && !window.getSelection()?.toString()) {
      event.preventDefault()
      void send('copy')
    }
  }

  const note = failure ?? drawError ?? (loading && !ready ? 'Reading the turns…' : null)
  const size = drawn ? `${drawn.width} × ${drawn.height}` : ''

  return (
    <div className="sh-scrim" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={sheetRef}
        className="sh-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Share as a picture"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="sh-head">
          <h2>Share as a picture</h2>
          <span className="sh-range">{turnRangeLabel(picked)}</span>
          <button type="button" className="sh-x" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="sh-body">
          <div className="sh-picker">
            <p className="sh-hint">
              Tap the turns to include. <span className="sh-hint-shift">Shift-click picks a run.</span>
            </p>
            <div ref={listRef} className="sh-turns" role="listbox" aria-multiselectable="true" aria-label="Turns">
              {rows.map((row) => {
                const on = picked.includes(row.index)
                return (
                  <button
                    key={row.index}
                    type="button"
                    role="option"
                    aria-selected={on}
                    data-turn={row.index}
                    className={`sh-turn${on ? ' on' : ''}`}
                    onClick={(event) => {
                      setPicked((prev) => pickTurn(prev, order, row.index, anchor, event.shiftKey))
                      setAnchor(row.index)
                    }}
                  >
                    <span className="sh-tick" aria-hidden="true">
                      {on ? '✓' : ''}
                    </span>
                    <span className="sh-turn-no">T{row.index}</span>
                    <span className="sh-turn-title">{row.title ?? row.promptHead ?? ''}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="sh-preview" aria-live="polite">
            {drawn ? (
              <img
                className={`sh-image${!upToDate || drawing ? ' redrawing' : ''}`}
                src={drawn.url}
                alt={`Picture of ${turnRangeLabel(drawn.picked)}`}
                draggable={false}
              />
            ) : (
              <div className="sh-placeholder">{note ?? 'Drawing the picture…'}</div>
            )}
          </div>
        </div>

        <footer className="sh-foot">
          <div className="sh-papers" role="radiogroup" aria-label="Paper">
            {POSTER_THEMES.map((name) => (
              <button
                key={name}
                type="button"
                role="radio"
                aria-checked={theme === name}
                className={`sh-paper sh-paper-${name}${theme === name ? ' on' : ''}`}
                title={POSTER_THEME_LABEL[name]}
                onClick={() => {
                  setTheme(name)
                  remember(THEME_KEY, name)
                }}
              >
                <span className="sh-paper-label">{POSTER_THEME_LABEL[name]}</span>
              </button>
            ))}
          </div>
          <label className="sh-toggle">
            <input
              type="checkbox"
              checked={hidePaths}
              onChange={(event) => {
                setHidePaths(event.target.checked)
                remember(PATHS_KEY, String(event.target.checked))
              }}
            />
            Hide home folder
          </label>
          <div className="sh-actions">
            {actions.map((action, i) => (
              <button
                key={action}
                type="button"
                className={i === 0 ? 'sh-primary' : 'sh-ghost'}
                disabled={!upToDate || drawing || busy !== null}
                onClick={() => void send(action)}
              >
                {busy === action ? '…' : POSTER_ACTION_LABEL[action]}
              </button>
            ))}
          </div>
        </footer>
        <p className={`sh-status${status && !status.ok ? ' failed' : ''}`} role="status">
          {status?.text ?? (drawn && note ? note : size)}
        </p>

        {/* The poster at full size, out of sight: the DOM the picture is drawn from. */}
        <div className="sh-stage" aria-hidden="true">
          {ready && (
            <SharePoster ref={posterRef} agentName={agentName} harness={harness} turns={turns} theme={theme} date={date} />
          )}
        </div>
      </div>
    </div>
  )
}
