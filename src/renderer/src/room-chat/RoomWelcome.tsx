import { ROOM_WELCOME_COPY, type HereOne, type WelcomeStep } from '../../../shared/room-welcome'
import { RoomAvatar } from './RoomAvatar'
import './room-chat.css'

/**
 * A MEMBER'S WELCOME TO A ROOM (shared/room-welcome.ts): drawn in the Room's
 * own surface, in place of its banner (the desktop's member view) or under the
 * selected sandbox (the console). Who shared what, who is here, and each thing
 * to do as the app's own button (.cr-ws-cancel, as NEW NOTE and SEND are) with
 * its one line. GOT IT puts it away for this Room. On the console (`look`)
 * the buttons are the console's own (console.css · .cd-primary, .cd-quiet).
 */

export type WelcomePress = WelcomeStep & { readonly onPress?: () => void }

const LOOKS = {
  app: { step: 'cr-ws-cancel', dismiss: 'cr-look-toggle cr-look-corner' },
  console: { step: 'cd-primary', dismiss: 'cd-quiet' }
} as const

export function RoomWelcome({
  owner,
  workspace,
  here,
  steps,
  onDismiss,
  look = 'app'
}: {
  owner: string
  workspace: string
  here: readonly HereOne[]
  steps: readonly WelcomePress[]
  onDismiss: () => void
  look?: keyof typeof LOOKS
}): React.JSX.Element {
  const classes = LOOKS[look]
  return (
    <section className={`cr-room-welcome cr-room-welcome-${look}`} aria-label="Welcome to this Room">
      <header className="cr-room-welcome-head">
        <p className="cr-room-welcome-title">
          {ROOM_WELCOME_COPY.title(owner)} <b>{workspace}</b> {ROOM_WELCOME_COPY.withYou}
        </p>
        <button type="button" className={classes.dismiss} onClick={onDismiss}>
          {ROOM_WELCOME_COPY.dismiss}
        </button>
      </header>
      {here.length > 0 && (
        <p className="cr-room-welcome-here">
          <span>{ROOM_WELCOME_COPY.here}</span>
          {here.map((one) => (
            <span key={one.username} className="cr-room-welcome-who">
              <RoomAvatar username={one.username} owner={one.owner} present={one.present} />
              {one.label}
              {one.owner && <small>owner</small>}
            </span>
          ))}
        </p>
      )}
      <ol className="cr-room-welcome-steps">
        {steps.map((step) => (
          <li key={step.kind} data-welcome-step={step.kind}>
            {step.href !== undefined ? (
              <a className={classes.step} href={step.href} target="_blank" rel="noopener noreferrer">
                {step.action}
              </a>
            ) : (
              <button type="button" className={classes.step} onClick={step.onPress}>
                {step.action}
              </button>
            )}
            <span>{step.line}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}
