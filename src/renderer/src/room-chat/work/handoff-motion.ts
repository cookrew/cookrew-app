/**
 * THE HANDOFF'S MOTION: once the sandbox took a task, each quoted thought
 * shrinks to a dot and slides into the capsule's Agents end, over
 * --gulpill-handoff-time (250ms; 0 under reduced motion, when nothing moves and
 * only the words change). Drawn on the body, so the preview may close at once.
 */

export function handoffMs(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 0
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0
  return durationMs(getComputedStyle(document.documentElement).getPropertyValue('--gulpill-handoff-time'))
}

/** A CSS time (`250ms`, `0.25s`) in milliseconds; anything else, 0. */
export function durationMs(raw: string): number {
  const said = raw.trim()
  const value = Number.parseFloat(said)
  if (!Number.isFinite(value) || value <= 0) return 0
  return said.endsWith('ms') ? value : said.endsWith('s') ? value * 1000 : value
}

const DOTS_MAX = 4

export function flyToAgents(from: readonly Element[], to: Element | null): void {
  const ms = handoffMs()
  if (ms === 0 || to === null || typeof document.body.animate !== 'function') return
  const end = to.getBoundingClientRect()
  from.slice(0, DOTS_MAX).forEach((one, i) => {
    const start = one.getBoundingClientRect()
    const dot = document.createElement('span')
    dot.className = 'gp-fly'
    dot.setAttribute('aria-hidden', 'true')
    dot.style.left = `${start.left + start.width / 2 - 5}px`
    dot.style.top = `${start.top + start.height / 2 - 5}px`
    document.body.appendChild(dot)
    const dx = end.left + end.width / 2 - (start.left + start.width / 2)
    const dy = end.top + end.height / 2 - (start.top + start.height / 2)
    const motion = dot.animate(
      [
        { transform: 'translate(0, 0) scale(1.6)', opacity: 0.9 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.6)`, opacity: 0.3 }
      ],
      { duration: ms, delay: i * 30, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)', fill: 'forwards' }
    )
    motion.onfinish = () => dot.remove()
    motion.oncancel = () => dot.remove()
  })
}
