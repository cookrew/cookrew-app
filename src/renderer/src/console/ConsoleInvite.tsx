import { GulpillWelcomeMark } from '../CrLogoMark'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { timeUntil } from '../../../shared/room-invite-time'
import type { RoomInvitePreview } from '../../../shared/room-invites'
import { createInviteFlow, INVITE_WORDS, type InviteCall, type InviteState } from './console-invite'
import type { ConsoleParts } from './console-wiring'

/**
 * THE JOIN PAGE (docs/room-ux/panel-join.html): <console>/invite#<token>.
 *
 * Drawn as the console draws its sign-in page (ConsoleShell.tsx · SignIn):
 * main.cd-page.cd-signin, the mark, the lead, and the room in a .cd-gate card.
 * Its own chunk: the console's first load carries none of it.
 */

export interface InvitePageViewProps {
  readonly state: InviteState
  /** Who is signed in, or null. */
  readonly username: string | null
  readonly now: number
  /** The sign-in could not start: its sentence. */
  readonly signInLine: string | null
  readonly onJoin: () => void
  readonly onSignIn: () => void
  readonly onCreateAccount: () => void
  readonly signingIn: boolean
  readonly onRetry: () => void
  readonly onMachines: () => void
}

function RoomCard({ preview, now, action, busy, onAction, line }: { preview: RoomInvitePreview; now: number; action: string; busy: boolean; onAction: () => void; line: string | null }): React.JSX.Element {
  const { room } = preview
  const left = timeUntil(preview.expiresAt, now)
  return (
    <section className="cd-gate" aria-label="The room">
      <p>
        <b>{room.workspace}</b> · @{room.account}’s sandbox<span className="cd-path">ROOM</span>
      </p>
      <p className="cd-user">
        Shared by @{room.owner}
        {left === null ? '' : ` · ends in ${left}`}
      </p>
      <p className="cd-gate-ways">
        <button type="button" className="cd-primary" disabled={busy} onClick={onAction}>
          {busy ? `${action}ing…` : action}
        </button>
      </p>
      {line && (
        <p className="cd-line" role="status">
          {line}
        </p>
      )}
    </section>
  )
}

const Page = ({ busy, children }: { busy?: boolean; children: React.ReactNode }): React.JSX.Element => (
  <main className="cd-page cd-signin" aria-busy={busy ? 'true' : undefined}>
    <h1 className="cd-mark"><GulpillWelcomeMark /></h1>
    {children}
  </main>
)

/** The link says it opens nothing (any more): its sentence, and the way to this account's machines. */
function Over({ sentence, username, onMachines }: { sentence: string; username: string | null; onMachines: () => void }): React.JSX.Element {
  return (
    <Page>
      <p className="cd-lead" role="status">
        {sentence}
      </p>
      {username !== null && (
        <p className="cd-gate-ways">
          <button type="button" className="cd-quiet" onClick={onMachines}>
            Your machines
          </button>
        </p>
      )}
    </Page>
  )
}

/** The page as drawn, from what it is told: no session, no calls, no clock. */
export function InvitePageView({ state, username, now, signInLine, onJoin, onSignIn, onCreateAccount, signingIn, onRetry, onMachines }: InvitePageViewProps): React.JSX.Element {
  switch (state.kind) {
    case 'loading':
      return (
        <Page busy>
          <p className="cd-lead">Opening the invite…</p>
        </Page>
      )
    case 'signed-out':
      return (
        <Page>
          <p className="cd-lead">{INVITE_WORDS.invitedNoName}</p>
          <section className="cd-gate" aria-label="Sign in">
            <p>{INVITE_WORDS.signInWhy}</p>
            <p className="cd-gate-ways">
              <button type="button" className="cd-primary" disabled={signingIn} onClick={onSignIn}>
                Sign in
              </button>
            </p>
            {signInLine && (
              <p className="cd-line" role="status">
                {signInLine}
              </p>
            )}
          </section>
          <p className="cd-line">
            New here?{' '}
            <button type="button" className="cd-quiet" disabled={signingIn} onClick={onCreateAccount}>
              Create an account
            </button>{' '}
            — you come back to this page.
          </p>
        </Page>
      )
    case 'preview':
      return (
        <Page>
          <p className="cd-lead">{INVITE_WORDS.invited(state.preview.room.owner)}</p>
          <RoomCard preview={state.preview} now={now} action="Join" busy={state.joining} onAction={onJoin} line={state.line} />
        </Page>
      )
    case 'already':
      return (
        <Page>
          <p className="cd-lead">{INVITE_WORDS.already}</p>
          <RoomCard preview={state.preview} now={now} action="Open" busy={state.joining} onAction={onJoin} line={state.line} />
        </Page>
      )
    case 'joined':
      return (
        <Page busy>
          <p className="cd-lead" role="status">
            You are in. Opening {state.room.workspace}…
          </p>
        </Page>
      )
    case 'failed':
      return (
        <Page>
          <p className="cd-lead" role="status">
            {state.message}
          </p>
          <p className="cd-gate-ways">
            <button type="button" className="cd-primary" onClick={onRetry}>
              Try again
            </button>
          </p>
        </Page>
      )
    case 'expired':
      return <Over sentence={INVITE_WORDS.expired} username={username} onMachines={onMachines} />
    case 'ended':
      return <Over sentence={INVITE_WORDS.ended} username={username} onMachines={onMachines} />
    case 'unknown':
      return <Over sentence={INVITE_WORDS.unknown} username={username} onMachines={onMachines} />
  }
}

/** This page's session as a bearer on the registry; none, or one the registry turned away, is a 401. */
function sessionCall(parts: ConsoleParts): InviteCall {
  const { session, registry } = parts
  return async (method, path, body) => {
    const token = await session.fresh()
    if (token === null) return { status: session.get().status === 'signed-out' ? 401 : 0, body: null }
    const answer = await registry(method, path, body, { authorization: `Bearer ${token}` })
    if (answer.status !== 401) return answer
    session.refused()
    // Renewal may succeed without changing the signed-in account. Offer a retry, not a second sign-in.
    return { status: session.get().status === 'signed-out' ? 401 : 0, body: null }
  }
}

export default function ConsoleInvite({ parts, notice }: { parts: ConsoleParts; notice: string | null }): React.JSX.Element {
  const { session, runtime, invite } = parts
  const who = useSyncExternalStore(session.subscribe, session.get, session.get)
  const flow = useMemo(
    () =>
      createInviteFlow({
        token: invite.token,
        forget: invite.forget,
        signedIn: () => session.get().status === 'signed-in',
        call: sessionCall(parts),
        open: runtime.selectRoom
      }),
    [parts, invite, session, runtime]
  )
  const state = useSyncExternalStore(flow.subscribe, flow.get, flow.get)
  const [signInLine, setSignInLine] = useState<string | null>(null)
  // Asked again whenever who is signed in changes: back from the sign-in page, or another tab's.
  useEffect(() => {
    void flow.load()
    return flow.cancel
  }, [flow, who])

  const [signingIn, setSigningIn] = useState(false)
  const signIn = async (mode?: 'create'): Promise<void> => {
    setSigningIn(true)
    setSignInLine(null)
    // Back to /invite afterwards (consoleRoutePath): the token waits in this tab, not in the address.
    const started = await runtime.signIn(mode).catch(() => ({ ok: false as const, message: 'Sign-in could not start. Try again in a moment.' }))
    if (!started.ok) {
      setSignInLine(started.message)
      setSigningIn(false)
    }
  }
  return (
    <InvitePageView
      state={state}
      username={who.status === 'signed-in' ? who.username : null}
      now={Date.now()}
      signInLine={signInLine ?? notice}
      signingIn={signingIn}
      onJoin={() => void flow.join()}
      onSignIn={() => void signIn()}
      onCreateAccount={() => void signIn('create')}
      onRetry={() => void flow.load()}
      onMachines={() => runtime.leave()}
    />
  )
}
