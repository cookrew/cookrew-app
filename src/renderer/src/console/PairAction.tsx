import { SEALED_ONLY_COPY } from '../account-pair-client'

/**
 * THE WAY TO PAIR, OFFERED WHERE A PAIRING IS ASKED FOR (QA 2026-12-04, F2).
 *
 * A sentence that tells this browser to pair with a machine comes with the page it pairs on:
 * console.cookrew.dev/pair, where the code the machine's New device → A phone shows is typed.
 * Directions alone were a dead end. `base`: the console's origin, for a page that is not the
 * console itself (a machine's own page); the console's own pages link in place.
 */
const PAIRING = new Set<string>([SEALED_ONLY_COPY.noCode, SEALED_ONLY_COPY.codeReplaced, SEALED_ONLY_COPY.unknown])

/** Does this sentence ask this browser to pair? Only the page's own sentences do: a machine's words never carry a link. */
export const needsPairing = (message: string | null | undefined): boolean => message != null && PAIRING.has(message)

export function PairAction({ message, base = '' }: { message: string | null | undefined; base?: string }): React.JSX.Element | null {
  if (!needsPairing(message)) return null
  return (
    <a className="cd-primary cd-pair-action" href={`${base}/pair`}>
      Pair this browser
    </a>
  )
}
