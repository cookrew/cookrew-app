// THE POSTER ITSELF: the DOM that becomes the shared picture (poster-raster.ts).
//
// It is drawn twice from the same markup: once in the sheet as you choose, and
// once into an SVG for the canvas. So it carries its own stylesheet as a
// <style> child, uses no app class it does not define, and every picture in it
// (the brand lockup) is a data URL. A blob: or http: picture would draw blank.

import { forwardRef } from 'react'
import { POSTER_CSS } from './poster-styles'
import { MarkdownText } from '../MarkdownText'
import { BRAND_LOCKUP_PNG } from '../brand-lockup-png'
import { qrMatrix, qrPath } from '../../../shared/qr'
import {
  POSTER_HEADLINE,
  POSTER_SITE,
  POSTER_SITE_LABEL,
  agentInitial,
  turnRangeLabel,
  type PosterTheme,
  type PosterTurn
} from './poster-model'

export interface SharePosterProps {
  agentName: string
  /** What runs the agent ("Claude", "Codex"…), printed under its name. */
  harness: string
  turns: readonly PosterTurn[]
  theme: PosterTheme
  /** The date printed in the head, already formatted (poster-model posterDate). */
  date: string
}

const QR_QUIET = 2

export const SharePoster = forwardRef<HTMLDivElement, SharePosterProps>(function SharePoster(
  { agentName, harness, turns, theme, date },
  ref
) {
  const range = turnRangeLabel(turns.map((t) => t.index))
  return (
    <div ref={ref} className={`sp-poster sp-theme-${theme}`} data-poster="">
      <style>{POSTER_CSS}</style>
      <header className="sp-head">
        <span className="sp-face" aria-hidden="true">
          {agentInitial(agentName)}
        </span>
        <div className="sp-who">
          <b>{agentName}</b>
          <span>{[harness, range].filter(Boolean).join(' · ')}</span>
        </div>
        <time>{date}</time>
      </header>
      <article className="sp-sheet">
        {turns.map((turn) => (
          <section key={turn.index} className="sp-turn">
            <div className="sp-turn-no">T{turn.index}</div>
            {turn.pieces.map((piece, i) => {
              if (piece.kind === 'you') {
                return (
                  <div key={i} className="sp-you">
                    <p>{piece.text}</p>
                  </div>
                )
              }
              if (piece.kind === 'notice') {
                return (
                  <div key={i} className="sp-notice">
                    {piece.text}
                  </div>
                )
              }
              return (
                <div key={i} className="sp-agent">
                  <div className="sp-agent-head">
                    <span className="sp-agent-name">{agentName}</span>
                    {piece.steps > 0 && (
                      <span className="sp-steps">
                        {piece.steps} step{piece.steps === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  {piece.text && (
                    <div className="sp-md">
                      <MarkdownText source={piece.text} />
                    </div>
                  )}
                </div>
              )
            })}
            {turn.pictures > 0 && (
              <div className="sp-pics">
                + {turn.pictures} picture{turn.pictures === 1 ? '' : 's'}
              </div>
            )}
          </section>
        ))}
      </article>
      <footer className="sp-foot">
        <div className="sp-brand">
          <img src={BRAND_LOCKUP_PNG} alt="Cookrew" />
          <p className="sp-headline">{POSTER_HEADLINE}</p>
          <p className="sp-site">{POSTER_SITE_LABEL}</p>
        </div>
        <PosterQr />
      </footer>
    </div>
  )
})

/** The way in: a QR to the site, dark on a light tile in every theme so any camera reads it. */
function PosterQr(): React.JSX.Element | null {
  const modules = qrMatrix(POSTER_SITE)
  if (!modules) return null
  const span = modules.length + QR_QUIET * 2
  return (
    <div className="sp-qr">
      <svg viewBox={`0 0 ${span} ${span}`} shapeRendering="crispEdges" role="img" aria-label={POSTER_SITE_LABEL}>
        <g transform={`translate(${QR_QUIET} ${QR_QUIET})`}>
          <path d={qrPath(modules)} fill="#111111" />
        </g>
      </svg>
      <span>Scan to try</span>
    </div>
  )
}
