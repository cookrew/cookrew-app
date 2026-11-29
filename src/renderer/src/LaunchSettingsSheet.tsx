// LAUNCH SETTINGS in ⋯: what used to be a launch line, as controls. They are read
// as the app starts and belong to this machine, so where the bridge has no such
// call (the phone, a served page) the row is simply not there.
//
// THE SHEET IS GROUPED BY WHEN A CHANGE TAKES EFFECT (2026-11-29 UX audit): the
// restart-time choices wear "On next start" and are kept by the Save in the sticky
// footer, which only appears once something changed; the Magpie switches wear
// "Right away" and save themselves; Your computers and Sandboxes are summaries
// with their full steps folded. Each row is a label, one line about the current
// state, and its control on the right; the long On/Off text sits under Details.
import { MagpieSwitches } from './routing/MagpieSwitches'
import { DevicesGuide } from './routing/DevicesGuide'
import { DEVICES_COPY } from '../../shared/devices-guide'
import { SWITCH_COPY } from '../../shared/account-guide-copy'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  LAUNCH_DEFAULTS,
  LAUNCH_ENV,
  LAUNCH_KEYS,
  LAUNCH_MULTIPLEXERS,
  LIVE_KEYS,
  type LaunchKey,
  type LaunchSaveFailure,
  type LaunchSaveResult,
  type LaunchStatus,
  type LaunchValues
} from '../../shared/launch-settings'
import { cookrew } from './api'
import { CrIcon } from './icons'
import { Section } from './launch-section'
import './grant-surface.css'
import './launch-settings.css'

const FAILURE: Readonly<Record<LaunchSaveFailure, string>> = {
  'invalid-registry': 'Use an https address.',
  'invalid-choice': 'That choice is not one Cookrew can use.',
  'signed-in': 'Sign out first: your session belongs to the registry you signed in at.',
  'write-failed': 'The settings could not be saved. Nothing changed.',
  'not-owner': 'Only the app’s own window can change these.'
}

/** What Save keeps: the Magpie switches save themselves the moment they change. */
export const SAVED_KEYS: readonly LaunchKey[] = LAUNCH_KEYS.filter((key) => !LIVE_KEYS.includes(key))

const HOST_LABELS: Readonly<Record<string, string>> = { herdr: 'herdr', tmux: 'tmux', direct: 'Direct' }

export const LS_COPY = {
  THIS_COMPUTER: 'This computer',
  HOST: 'Terminal host',
  HOST_KEEPS: 'Agents outlive the app. Tried first; if it is not installed, Cookrew falls back to the next one.',
  DIRECT_NOTE: 'Agents end when Cookrew quits or its window closes.',
  MOVE_NOTE:
    'After a restart, each agent moves when its workspace next opens: it is stopped on the old host and resumed on this one, so a turn in progress is lost. Other terminals stay on the old host, and a new one starts beside them.',
  WORKSPACES: 'Run workspaces independently',
  WORKSPACES_ON: 'Each workspace keeps its own address, and served crews keep answering.',
  WORKSPACES_OFF: 'One workspace at a time: the one you leave is dropped, its agents keep running.',
  WORKSPACES_MORE:
    'Off: Cookrew holds one workspace at a time and drops the one you leave, though agents there keep running. Workspaces lose their own addresses, served crews stop answering, and a phone that switches workspace moves this window too.',
  PAGES: 'Run pages in Chrome',
  PAGES_ON: 'Pages keep running in a background Chrome, and a phone can use them live.',
  PAGES_OFF: 'Pages live in this window, and a phone sees pictures of them.',
  PAGES_MORE:
    'On: pages run in a background Chrome, keep going in workspaces you are not in, and a phone can watch and use them live. Off: pages live in this window, and a phone only sees pictures of them. Needs Chrome, Chromium or Edge; without one this stays off.',
  DETAILS: 'Details',
  ADVANCED: 'Advanced',
  REGISTRY: 'Registry',
  REGISTRY_NOTE: 'Your account, phones reaching you from anywhere, and served crews all go through it.',
  SIGNED_IN: 'Sign out to change this: your session belongs to this registry.',
  DEFAULTS: 'Use defaults',
  DEFAULTS_NOTE: 'Put these back to what a fresh install uses.',
  CHANGES: (n: number): string => `${n} ${n === 1 ? 'change' : 'changes'}`,
  APPLIES: 'on next start',
  DISCARD: 'Discard',
  SAVE: 'Save',
  SAVE_MOVE: 'Save and move agents',
  SAVED: 'Saved.',
  SAVED_RESTART: 'Saved. Restart Cookrew to use these.'
} as const

export interface LaunchSettingsViewProps {
  draft: LaunchValues
  status: LaunchStatus
  saved: boolean
  error: string | null
  busy: boolean
  onDraft: (draft: LaunchValues) => void
  onSave: () => void
  onReset: () => void
  onDiscard?: () => void
  onClose: () => void
}

type FieldProps = Pick<LaunchSettingsViewProps, 'draft' | 'status' | 'onDraft'>

function Pinned({ name, status }: { name: LaunchKey; status: LaunchStatus }): React.JSX.Element | null {
  if (!status.pinned.includes(name)) return null
  return <p className="gs-hint ls-wide">Set by {LAUNCH_ENV[name]} for this launch. Start Cookrew without it to change this here.</p>
}

/** A direct host has nothing to move: its agents ended with the last run. */
const movesHost = (draft: LaunchValues, status: LaunchStatus): boolean =>
  !status.pinned.includes('multiplexer') && status.running.multiplexer !== 'direct' && draft.multiplexer !== status.running.multiplexer

export const changedKeys = (draft: LaunchValues, status: LaunchStatus): LaunchKey[] => SAVED_KEYS.filter((key) => draft[key] !== status.values[key])

function More({ text }: { text: string }): React.JSX.Element {
  return (
    <details className="ls-more ls-wide">
      <summary>{LS_COPY.DETAILS}</summary>
      <p>{text}</p>
    </details>
  )
}

function HostRow({ draft, status, onDraft }: FieldProps): React.JSX.Element {
  const hosts = [...new Set<string>([...LAUNCH_MULTIPLEXERS, draft.multiplexer])]
  const held = status.pinned.includes('multiplexer')
  return (
    <div className="ls-row" data-row="host">
      <span className="ls-row-label" id="launch-host">
        {LS_COPY.HOST}
      </span>
      <div className="ls-seg" role="radiogroup" aria-labelledby="launch-host">
        {hosts.map((host) => (
          <label key={host}>
            <input type="radio" name="launch-host" value={host} checked={draft.multiplexer === host} disabled={held} onChange={() => onDraft({ ...draft, multiplexer: host })} />
            <span>{HOST_LABELS[host] ?? host}</span>
          </label>
        ))}
      </div>
      <p className="gs-hint ls-wide">{draft.multiplexer === 'direct' ? LS_COPY.DIRECT_NOTE : LS_COPY.HOST_KEEPS}</p>
      {movesHost(draft, status) && <p className="ls-callout ls-wide">{LS_COPY.MOVE_NOTE}</p>}
      <Pinned name="multiplexer" status={status} />
    </div>
  )
}

function ToggleRow(props: { name: 'interactiveBrowser' | 'multiInstance'; label: string; on: string; off: string; more: string } & FieldProps): React.JSX.Element {
  const { name, label, on, off, more, draft, status, onDraft } = props
  const id = `launch-${name}`
  return (
    <div className="ls-row" data-row={name}>
      <label className="ls-row-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="ls-toggle"
        type="checkbox"
        role="switch"
        checked={draft[name]}
        disabled={status.pinned.includes(name)}
        onChange={(event) => onDraft({ ...draft, [name]: event.target.checked })}
      />
      <p className="gs-hint ls-wide">{draft[name] ? on : off}</p>
      <More text={more} />
      <Pinned name={name} status={status} />
    </div>
  )
}

/** The registry, rarely changed and held while signed in: folded under Advanced with Use defaults. */
function Advanced({ draft, status, onDraft, busy, onReset, open, onOpen }: FieldProps & { busy: boolean; onReset: () => void; open: boolean; onOpen: (open: boolean) => void }): React.JSX.Element {
  const held = status.pinned.includes('registry') || status.signedIn
  return (
    <details className="ls-advanced" open={open} onToggle={(event) => onOpen(event.currentTarget.open)}>
      <summary>
        <span>{LS_COPY.ADVANCED}</span>
        <small>{draft.registry.replace(/^https?:\/\//, '')}</small>
      </summary>
      <div className="ls-group">
        <div className="ls-row ls-row-stack" data-row="registry">
          <label className="ls-row-label" htmlFor="launch-registry">
            {LS_COPY.REGISTRY}
          </label>
          <input
            id="launch-registry"
            className="gs-input ls-registry"
            value={draft.registry}
            disabled={held}
            spellCheck={false}
            onChange={(event) => onDraft({ ...draft, registry: event.target.value })}
          />
          <p className="gs-hint ls-wide">{LS_COPY.REGISTRY_NOTE}</p>
          {status.signedIn && <p className="gs-hint ls-wide">{LS_COPY.SIGNED_IN}</p>}
          <Pinned name="registry" status={status} />
        </div>
        <div className="ls-row" data-row="defaults">
          <span className="gs-hint">{LS_COPY.DEFAULTS_NOTE}</span>
          <button type="button" className="gs-ghost ls-small-btn" onClick={onReset} disabled={busy}>
            {LS_COPY.DEFAULTS}
          </button>
        </div>
      </div>
    </details>
  )
}

/** Sticky at the sheet's foot, and there only while it has something to say. */
function Foot({ draft, status, saved, error, busy, onSave, onDiscard }: Pick<LaunchSettingsViewProps, 'draft' | 'status' | 'saved' | 'error' | 'busy' | 'onSave' | 'onDiscard'>): React.JSX.Element | null {
  const changed = changedKeys(draft, status)
  const edited = changed.length > 0
  const settled = !edited && (saved || status.restart)
  if (!edited && error === null && !settled) return null
  return (
    <div className="ls-foot" data-edited={edited}>
      {error !== null ? (
        <p className="gs-paste-error ls-foot-msg" role="alert">
          {error}
        </p>
      ) : edited ? (
        <p className="ls-foot-msg">
          <b>{LS_COPY.CHANGES(changed.length)}</b> · {LS_COPY.APPLIES}
        </p>
      ) : (
        <p className="ls-foot-msg">{status.restart ? LS_COPY.SAVED_RESTART : LS_COPY.SAVED}</p>
      )}
      {edited && onDiscard && (
        <button type="button" className="gs-ghost" onClick={onDiscard} disabled={busy}>
          {LS_COPY.DISCARD}
        </button>
      )}
      {edited && (
        <button type="button" className="gs-primary" onClick={onSave} disabled={busy}>
          {movesHost(draft, status) ? LS_COPY.SAVE_MOVE : LS_COPY.SAVE}
        </button>
      )}
    </div>
  )
}

export function LaunchSettingsView({ draft, status, saved, error, busy, onDraft, onSave, onReset, onDiscard, onClose }: LaunchSettingsViewProps): React.JSX.Element {
  const field = { draft, status, onDraft }
  // A registry being typed, or a save refused, keeps Advanced open.
  const [advanced, setAdvanced] = useState(draft.registry !== status.values.registry)
  useEffect(() => {
    if (error !== null) setAdvanced(true)
  }, [error])
  return (
    <div className="gs-scrim cr-sheet" role="dialog" aria-modal="true" aria-label="Launch settings">
      <div
        className="gs-sheet gs-small cr-sheet ls-sheet"
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') onClose()
        }}
      >
        <header className="gs-sheet-head">
          <h2>Launch settings</h2>
          <button type="button" className="gs-x" onClick={onClose} aria-label="Close" autoFocus>
            ✕
          </button>
        </header>
        <Section title={LS_COPY.THIS_COMPUTER} when="next-start" />
        <div className="ls-group">
          <HostRow {...field} />
          <ToggleRow name="multiInstance" label={LS_COPY.WORKSPACES} on={LS_COPY.WORKSPACES_ON} off={LS_COPY.WORKSPACES_OFF} more={LS_COPY.WORKSPACES_MORE} {...field} />
          <ToggleRow name="interactiveBrowser" label={LS_COPY.PAGES} on={LS_COPY.PAGES_ON} off={LS_COPY.PAGES_OFF} more={LS_COPY.PAGES_MORE} {...field} />
        </div>
        <Advanced {...field} busy={busy} onReset={onReset} open={advanced} onOpen={setAdvanced} />
        <Section title={SWITCH_COPY.HEAD} when="right-away" />
        <MagpieSwitches installed variant="sheet" />
        <DevicesGuide compact modelHere={false} model={<small>{DEVICES_COPY.MODEL_ROUTING}</small>} sandboxes />
        <Foot draft={draft} status={status} saved={saved} error={error} busy={busy} onSave={onSave} onDiscard={onDiscard} />
      </div>
    </div>
  )
}

/** Only what Save keeps travels: the live switches already saved themselves. */
export const savedPart = (draft: LaunchValues): Partial<LaunchValues> => Object.fromEntries(SAVED_KEYS.map((key) => [key, draft[key]]))

export function LaunchSettingsSheet({ onClose }: { onClose: () => void }): React.JSX.Element | null {
  const [status, setStatus] = useState<LaunchStatus | null>(null)
  const [draft, setDraft] = useState<LaunchValues | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const take = (next: LaunchStatus): void => {
    setStatus(next)
    setDraft(next.values)
  }

  useEffect(() => {
    let alive = true
    void cookrew()
      .launchSettings?.()
      .then((next) => {
        if (!alive) return
        if (next) take(next)
        else onClose()
      })
      // Nothing to show: closing leaves the row able to try again.
      .catch(() => onClose())
    return () => {
      alive = false
    }
  }, [onClose])

  // On the window as well: a pressed button goes disabled while saving, focus falls to
  // the body, and the sheet's own handler no longer hears the key.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  if (status === null || draft === null) return null

  const edit = (next: LaunchValues): void => {
    setDraft(next)
    setSaved(false)
    setError(null)
  }

  const save = (): void => {
    setBusy(true)
    setError(null)
    void cookrew()
      .saveLaunchSettings?.(savedPart(draft))
      .then((result: LaunchSaveResult) => {
        if (!result.ok) return setError(FAILURE[result.reason])
        take(result.status)
        setSaved(true)
      })
      .catch(() => setError(FAILURE['write-failed']))
      .finally(() => setBusy(false))
  }

  // Into the draft, not the file: going back to herdr moves agents like any other
  // change, so it passes the same warning and the same button. What a variable or a
  // session holds stays as it is, and so do the live switches, which are not Save's.
  const reset = (): void => {
    const held = (key: LaunchKey): boolean => status.pinned.includes(key) || (key === 'registry' && status.signedIn) || LIVE_KEYS.includes(key)
    edit({ ...LAUNCH_DEFAULTS, ...Object.fromEntries((Object.keys(LAUNCH_DEFAULTS) as LaunchKey[]).filter(held).map((key) => [key, draft[key]])) })
  }

  return createPortal(
    <LaunchSettingsView
      draft={draft}
      status={status}
      saved={saved}
      error={error}
      busy={busy}
      onDraft={edit}
      onSave={save}
      onReset={reset}
      onDiscard={() => edit(status.values)}
      onClose={onClose}
    />,
    document.body
  )
}

export function LaunchSettingsRow({ onOpen }: { onOpen: () => void }): React.JSX.Element | null {
  if (cookrew().launchSettings === undefined) return null
  return (
    <button type="button" className="cr-more-item" onClick={onOpen}>
      <CrIcon name="terminal" />
      <span className="cr-more-label">Launch settings</span>
    </button>
  )
}
