import { describe, expect, it } from 'vitest'
import { agentRules } from '../note-site/rules.mjs'
import { emptyDoc } from '../note-site/board.mjs'

const state = {
  ...emptyDoc(),
  roster: { Quinn: { kind: 'coordinator', lane: 'test' }, Atlas: { kind: 'orchestrator', lane: null }, Remy: { kind: 'executor', lane: null } },
  lines: [
    { id: 'L1', lane: 'work', status: 'doing', claim: 'Atlas', parent: null },
    { id: 'L2', lane: 'work', status: 'doing', claim: 'Remy', parent: 'L1' },
    { id: 'L3', lane: 'work', status: 'open', claim: null, parent: null },
    { id: 'L4', lane: 'test', status: 'done', claim: null, parent: null },
    { id: 'L5', lane: 'work', status: 'done', claim: null, parent: null }
  ]
} as never

describe('the sheet’s rules for agents', () => {
  const text = agentRules({ doc: 'release-room', url: 'http://127.0.0.1:5411/d/release-room', api: 'http://127.0.0.1:5411/api/d/release-room', card: 'TODO', state })

  it('says what the sheet is, how to act, and the exact ids', () => {
    expect(text).toContain('TODO SHEET · release-room')
    expect(text).toContain('cookrew browser fill "TODO" "#new" "YourName: one line of work"')
    expect(text).toContain('cookrew browser fill "TODO" "#act-L3" "YourName: done result"')
    expect(text).toContain('cookrew browser text "TODO" "#board"')
    expect(text).toContain('cookrew browser text "TODO" "#agent-rules"')
    expect(text).toContain('http://127.0.0.1:5411/api/d/release-room/op')
  })

  it('gives each kind its own rule, and the safety rules', () => {
    for (const kind of ['executor:', 'orchestrator:', 'coordinator:']) expect(text).toContain(kind)
    expect(text).toContain('One holder: never write a row someone else holds')
    expect(text).toContain('Retrying is safe')
    expect(text).toContain('No secrets, file paths, hosts, emails or tokens')
    expect(text).toContain('A finished parent reopens automatically')
  })

  it('says how the owner\'s words reach an agent (owner 12-18: 把规则写进看板里)', () => {
    expect(text).toContain("HOW THE OWNER'S WORDS REACH YOU")
    expect(text).toContain("On the owner's own computer each line is the words alone, with no speaker; only in a")
    expect(text).toContain('sandbox is it "who: words", the speaker\'s user id')
    expect(text).toContain('or further on after a space')
    expect(text).toContain('"N NEED YOU" (a question waits on the owner) · "N REPLIED" (a reply not read yet)')
  })

    it('says what is on the sheet right now', () => {
    expect(text).toContain('On the sheet: Quinn (coordinator, test), Atlas (orchestrator), Remy (executor).')
    expect(text).toContain('In progress: L1, L2. To do: L3. Test plan: L4.')
    expect(text).toContain('Release plan: none. Done: L5.')
  })
})
