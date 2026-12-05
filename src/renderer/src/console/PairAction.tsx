import { needsPairing } from '../account-pair-client'

/**
 * THE WAY TO PAIR, OFFERED WHERE A PAIRING IS ASKED FOR (QA 2026-12-04, F2).
 *
 * A sentence that tells this browser to pair with a machine comes with the page it pairs on:
 * console.cookrew.dev/pair, where the code the machine's New device → A phone shows is typed.
 * Directions alone were a dead end. `base`: the console's origin, for a page that is not the
 * console itself (a machine's own page); the console's own pages link in place.
 */
export { needsPairing }

/** The link itself: to the pair page, where the machine's code is typed. */
export function PairLink({ base = '' }: { base?: string }): React.JSX.Element {
  return (
    <a className="cd-primary cd-pair-action" href={`${base}/pair`}>
      Pair this browser
    </a>
  )
}

export function PairAction({ message, base = '' }: { message: string | null | undefined; base?: string }): React.JSX.Element | null {
  return needsPairing(message) ? <PairLink base={base} /> : null
}
