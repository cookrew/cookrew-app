import { memo, type Ref } from 'react'
import { MarkdownText } from '../../MarkdownText'
import { RoomAvatar } from '../RoomAvatar'
import { clockOf } from './room-work-copy'
import type { FeedItem, TaskLink, WorkMessage } from './room-work-model'
import { TaskCard } from './TaskCard'
import { useWorkScope } from './work-context'

export interface FeedActs {
  readonly selected: ReadonlySet<number>
  /** May this person hand thoughts to an agent here? */
  readonly canStart: boolean
  readonly onToggle: (id: number) => void
  readonly onHandoff: (id: number) => void
  readonly onReply: (message: WorkMessage) => void
  readonly onMention: (username: string) => void
}

/**
 * THE CONVERSATION: who said what and when, what it answers, which are
 * thoughts, and each task once, where it began. A person's line can be
 * selected (with others', from anyone) and handed to an agent; a line a task
 * was made from links to that task's card.
 */
export function WorkFeed(props: { items: readonly FeedItem[]; acts: FeedActs; highlight: number | null; feedRef: Ref<HTMLDivElement> }): React.JSX.Element {
  const { copy } = useWorkScope()
  return (
    <div ref={props.feedRef} className="gp-feed" role="log" aria-live="polite" aria-relevant="additions" aria-label={copy.composer}>
      {props.items.map((item) =>
        item.kind === 'task' ? (
          <div key={`t:${item.view.task.id}`} className={`gp-row gp-row-task${props.highlight === item.view.anchorId ? ' gp-flash' : ''}`}>
            <TaskCard view={item.view} />
          </div>
        ) : (
          <FeedLine
            key={item.message.id}
            message={item.message}
            tasks={item.tasks}
            acts={props.acts}
            selected={props.acts.selected.has(item.message.id)}
            flash={props.highlight === item.message.id}
          />
        )
      )}
    </div>
  )
}

const FeedLine = memo(function FeedLine(props: { message: WorkMessage; tasks: readonly TaskLink[]; acts: FeedActs; selected: boolean; flash: boolean }): React.JSX.Element {
  const { copy, byId, jumpTo } = useWorkScope()
  const { message, acts, selected } = props
  const agent = message.author.role === 'agent'
  const when = clockOf(message.at)
  const answered = message.replyTo !== undefined ? (byId.get(message.replyTo) ?? null) : null
  return (
    <div
      className={`gp-row gp-line${agent ? ' gp-line-agent' : ''}${selected ? ' selected' : ''}${props.flash ? ' gp-flash' : ''}`}
      data-room-message={message.id}
      tabIndex={-1}
      aria-label={`@${message.author.username}, ${when.full}${selected ? `, ${copy.selected}` : ''}`}>
      <div className="gp-line-head">
        {agent ? (
          <span className="gp-agent-dot" aria-hidden="true">
            ✦
          </span>
        ) : (
          <RoomAvatar username={message.author.username} />
        )}
        <button type="button" className="gp-author" title={copy.reply} onClick={() => acts.onMention(message.author.username)}>
          @{message.author.username}
        </button>
        <button type="button" className="gp-time" title={when.full} onClick={() => jumpTo(message.id)}>
          <time dateTime={new Date(message.at).toISOString()}>{when.short}</time>
        </button>
        {message.thought === true && <span className="gp-thought">{copy.thought}</span>}
        {selected && (
          <span className="gp-selected-tag">
            <span aria-hidden="true">✓ </span>
            {copy.selected}
          </span>
        )}
      </div>
      {answered !== null && (
        <button type="button" className="gp-reply-to" onClick={() => jumpTo(answered.id)}>
          <span aria-hidden="true">↳ </span>
          {copy.replyTo(answered.author.username)}: {answered.text.length > 48 ? `${answered.text.slice(0, 47)}…` : answered.text}
        </button>
      )}
      <div className="gp-line-text md">{agent ? <MarkdownText source={message.text} /> : message.text}</div>
      <div className="gp-line-acts">
        <button type="button" className="gp-act" onClick={() => acts.onReply(message)}>
          {copy.reply}
        </button>
        {!agent && acts.canStart && (
          <>
            <button type="button" className="gp-act" aria-pressed={selected} onClick={() => acts.onToggle(message.id)}>
              <span aria-hidden="true">{selected ? '☑ ' : '☐ '}</span>
              {copy.select}
            </button>
            <button type="button" className="gp-act gp-act-agent" onClick={() => acts.onHandoff(message.id)}>
              <span aria-hidden="true">✦ </span>
              {copy.handoff}
            </button>
          </>
        )}
        {props.tasks.map((link) => (
          <button key={link.id} type="button" className="gp-act gp-act-task" onClick={() => jumpTo(link.anchorId)}>
            → {copy.toTask}
          </button>
        ))}
      </div>
    </div>
  )
})
