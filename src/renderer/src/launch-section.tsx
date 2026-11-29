// A LAUNCH SETTINGS SECTION HEAD: its name, and when a change in it takes effect.
// Its own module so the guide and the sandboxes (drawn inside the sheet) can wear
// it without importing the sheet that imports them.
import './launch-settings.css'

export const WHEN_COPY = {
  'next-start': 'On next start',
  'right-away': 'Right away'
} as const

export type SectionWhen = keyof typeof WHEN_COPY

export function Section({ title, when }: { title: string; when?: SectionWhen }): React.JSX.Element {
  return (
    <div className="ls-sec">
      <span>{title}</span>
      {when && (
        <em className="ls-badge" data-when={when}>
          {WHEN_COPY[when]}
        </em>
      )}
    </div>
  )
}
