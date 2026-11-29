import { useEffect, useState } from 'react'
import { cookrew } from '../api'
import { SWITCH_COPY } from '../../../shared/account-guide-copy'
import { LAUNCH_ENV, type LiveValues } from '../../../shared/launch-settings'
import { openMagpieSettings } from './magpie-card'
import '../first-run/first-run.css'

/**
 * THE TWO MAGPIE SWITCHES: use Magpie at all, and use another computer's Magpie.
 * Both are live (main/launch-settings.ts · LIVE_KEYS): saved and applied at once,
 * no restart. Drawn in Launch settings and in the first-run guide, the same view.
 * "Open Magpie settings" starts Magpie's own page and opens it in a card, so all
 * of Magpie (accounts, keys, groups, a Remote magpie provider) is configured here.
 */

export interface MagpieSwitchesViewProps {
  values: LiveValues
  /** Held by a variable from this launch. */
  pinned: readonly ('magpie' | 'magpieRemote')[]
  /** Magpie is on this computer at all. */
  installed: boolean
  busy: boolean
  problem: string | null
  onSet: (values: Partial<LiveValues>) => void
  onConfigure: () => void
  /** `sheet` wears Launch settings' own rows (a switch on the right, the long note folded); `guide` the first-run page's. */
  variant?: 'guide' | 'sheet'
}

type CheckProps = { checked: boolean; disabled: boolean; label: string; note: string; held: string | null; onChange: (on: boolean) => void; name: string }

function Check({ checked, disabled, label, note, held, onChange, name }: CheckProps): React.JSX.Element {
  return (
    <label className="fr-check mg-check">
      <input type="checkbox" name={name} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        <small>{note}</small>
        {held && <small className="fr-note">{held}</small>}
      </span>
    </label>
  )
}

/** Launch settings' row: label, a switch on the right, one line under it, the long note folded. */
function SwitchRow({ checked, disabled, label, note, held, onChange, name, more }: CheckProps & { more?: string }): React.JSX.Element {
  const id = `launch-${name}`
  return (
    <div className="ls-row" data-row={name}>
      <label className="ls-row-label" htmlFor={id}>
        {label}
      </label>
      <input id={id} className="ls-toggle" type="checkbox" role="switch" name={name} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <p className="gs-hint ls-wide">{note}</p>
      {more && (
        <details className="ls-more ls-wide">
          <summary>Details</summary>
          <p>{more}</p>
        </details>
      )}
      {held && <p className="gs-hint ls-wide">{held}</p>}
    </div>
  )
}

function SheetView({ values, pinned, installed, busy, problem, onSet, onConfigure }: MagpieSwitchesViewProps): React.JSX.Element {
  const held = (key: 'magpie' | 'magpieRemote'): string | null => (pinned.includes(key) ? SWITCH_COPY.PINNED(LAUNCH_ENV[key]) : null)
  return (
    <div className="mg-switches ls-group" data-magpie={values.magpie ? 'on' : 'off'} data-remote={values.magpieRemote ? 'on' : 'off'}>
      <SwitchRow
        name="magpie"
        checked={values.magpie}
        disabled={busy || pinned.includes('magpie')}
        label={SWITCH_COPY.USE}
        note={values.magpie ? SWITCH_COPY.USE_ON : SWITCH_COPY.USE_OFF}
        more={SWITCH_COPY.USE_NOTE}
        held={held('magpie')}
        onChange={(on) => onSet({ magpie: on })}
      />
      <SwitchRow
        name="magpieRemote"
        checked={values.magpie && values.magpieRemote}
        disabled={busy || !values.magpie || pinned.includes('magpieRemote')}
        label={SWITCH_COPY.REMOTE_SHORT}
        note={values.magpie ? SWITCH_COPY.REMOTE_ON : SWITCH_COPY.REMOTE_NEEDS}
        more={values.magpie ? SWITCH_COPY.REMOTE_NOTE : undefined}
        held={held('magpieRemote')}
        onChange={(on) => onSet({ magpieRemote: on })}
      />
      {values.magpie && (
        <div className="ls-row" data-row="magpie-settings">
          <span className="ls-row-label">{SWITCH_COPY.SETTINGS}</span>
          <button type="button" className="gs-ghost ls-small-btn" disabled={busy || !installed} onClick={onConfigure}>
            {busy ? SWITCH_COPY.CONFIGURING : SWITCH_COPY.OPEN}
          </button>
          <p className="gs-hint ls-wide">{installed ? SWITCH_COPY.SETTINGS_NOTE : SWITCH_COPY.NOT_INSTALLED}</p>
        </div>
      )}
      {problem && (
        <p className="gs-paste-error ls-row" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}

export function MagpieSwitchesView(props: MagpieSwitchesViewProps): React.JSX.Element {
  const { values, pinned, installed, busy, problem, onSet, onConfigure, variant = 'guide' } = props
  if (variant === 'sheet') return <SheetView {...props} />
  const held = (key: 'magpie' | 'magpieRemote'): string | null => (pinned.includes(key) ? SWITCH_COPY.PINNED(LAUNCH_ENV[key]) : null)
  return (
    <div className="mg-switches" data-magpie={values.magpie ? 'on' : 'off'} data-remote={values.magpieRemote ? 'on' : 'off'}>
      <Check name="magpie" checked={values.magpie} disabled={busy || pinned.includes('magpie')} label={SWITCH_COPY.USE} note={SWITCH_COPY.USE_NOTE} held={held('magpie')} onChange={(on) => onSet({ magpie: on })} />
      <Check
        name="magpieRemote"
        checked={values.magpie && values.magpieRemote}
        disabled={busy || !values.magpie || pinned.includes('magpieRemote')}
        label={SWITCH_COPY.REMOTE}
        note={values.magpie ? SWITCH_COPY.REMOTE_NOTE : SWITCH_COPY.REMOTE_NEEDS}
        held={held('magpieRemote')}
        onChange={(on) => onSet({ magpieRemote: on })}
      />
      {values.magpie && (
        <div className="mg-configure">
          <button type="button" className="fr-fix" disabled={busy || !installed} onClick={onConfigure}>
            {busy ? SWITCH_COPY.CONFIGURING : SWITCH_COPY.CONFIGURE}
          </button>
          <small>{installed ? SWITCH_COPY.CONFIGURE_NOTE : SWITCH_COPY.NOT_INSTALLED}</small>
        </div>
      )}
      <small className="fr-why">{SWITCH_COPY.LIVE}</small>
      {problem && (
        <p className="fr-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}

/** The switches as they are now, kept current by main's push. Null until read, or on a bridge without them. */
export function useMagpieSwitches(): { values: LiveValues | null; pinned: readonly ('magpie' | 'magpieRemote')[] } {
  const [values, setValues] = useState<LiveValues | null>(null)
  const [pinned, setPinned] = useState<readonly ('magpie' | 'magpieRemote')[]>([])
  useEffect(() => {
    const api = cookrew()
    let live = true
    void api
      .launchLive?.()
      .then((next) => live && next && setValues(next))
      .catch(() => undefined)
    void api
      .launchSettings?.()
      .then((status) => live && status && setPinned(status.pinned.filter((key): key is 'magpie' | 'magpieRemote' => key === 'magpie' || key === 'magpieRemote')))
      .catch(() => undefined)
    const off = api.onLaunchLive?.((next) => live && setValues(next))
    return () => {
      live = false
      off?.()
    }
  }, [])
  return { values, pinned }
}

/** Absent where the bridge has no switches (the phone, an older desktop). */
export function MagpieSwitches({ installed, variant = 'guide' }: { installed: boolean; variant?: 'guide' | 'sheet' }): React.JSX.Element | null {
  const { values, pinned } = useMagpieSwitches()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (values === null || typeof cookrew().setLaunchLive !== 'function') return null
  return (
    <MagpieSwitchesView
      variant={variant}
      values={values}
      pinned={pinned}
      installed={installed}
      busy={busy}
      problem={problem}
      onSet={(next) => {
        setProblem(null)
        void cookrew()
          .setLaunchLive?.(next)
          .then((answer) => {
            if (!answer.ok) setProblem('Could not save the Magpie switch.')
          })
          .catch(() => setProblem('Could not save the Magpie switch.'))
      }}
      onConfigure={() => {
        setBusy(true)
        setProblem(null)
        // One way in: main signs the card in, the card holds the bare address (magpie-card.ts).
        void openMagpieSettings()
          .then((why) => {
            if (why !== null) setProblem(why)
          })
          .finally(() => setBusy(false))
      }}
    />
  )
}
