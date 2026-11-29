// A subagent's transcript, opened through the one stream service as a card of its own (stream-service.ts).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createStreamService } from '../src/main/stream-service'
import { TraceReader } from '../src/main/trace'
import { WorkspaceStore } from '../src/main/store'
import { subagentStreamId } from '../src/shared/subagents'

const T0 = Date.parse('2026-11-29T00:00:00.000Z')
const iso = (s: number): string => new Date(T0 + s * 1000).toISOString()
const line = (rec: object): string => JSON.stringify(rec)

function bed() {
  const root = mkdtempSync(path.join(tmpdir(), 'sub-stream-'))
  const dir = path.join(root, 'sess', 'subagents')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'agent-a467fb5.jsonl')
  writeFileSync(
    file,
    [
      line({ type: 'user', isSidechain: true, uuid: 'u1', timestamp: iso(1), message: { role: 'user', content: 'Make the registry return the configured address.' } }),
      line({ type: 'assistant', isSidechain: true, uuid: 'a1', timestamp: iso(2), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'registry/src/relay-pass.ts' } }] } }),
      line({ type: 'user', isSidechain: true, uuid: 'u2', timestamp: iso(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'export function issuePass' }] } }),
      line({ type: 'assistant', isSidechain: true, uuid: 'a2', timestamp: iso(4), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'issuePass now carries node.address.' }] } })
    ].join('\n') + '\n'
  )
  const store = new WorkspaceStore(mkdtempSync(path.join(tmpdir(), 'sub-ws-')))
  const traces = new TraceReader(store, { projectsDir: root })
  const id = subagentStreamId('relay', 'a467fb5')
  const service = createStreamService({
    nodeOf: () => null,
    documentOf: (target, kind) => traces.documentOf(target, kind),
    subagentFile: (streamId) => (streamId === id ? file : streamId === subagentStreamId('relay', 'gone') ? path.join(dir, 'agent-gone.jsonl') : null),
    markOptions: { dir: mkdtempSync(path.join(tmpdir(), 'sub-marks-')) },
    stateOptions: { dir: mkdtempSync(path.join(tmpdir(), 'sub-state-')) },
    chainCoalesceMs: 0
  })
  return { service, id, file }
}

describe('a subagent stream', () => {
  it('is a file source whose chain is its one transcript', async () => {
    const { service, id, file } = bed()
    expect(service.sourceOf(id)).toBe('file')
    expect((await service.chain(id)).files).toEqual([{ sessionId: 'a467fb5', file, kind: 'claude' }])
  })

  it('reads as one exchange: the brief, the tool call and the reply', async () => {
    const { service, id } = bed()
    const page = await service.blocks(id, { limit: 10 })
    expect(page.blocks).toHaveLength(1)
    const tail = await service.tailState(id)
    expect(tail.block?.reply ?? '').toContain('issuePass now carries node.address.')
    expect(tail.final).toBe(true)
  })

  it('refuses marks, has no rewinds, and reports a missing file honestly', async () => {
    const { service, id } = bed()
    expect(service.writeMark(id, { identity: 'x', title: 'y' } as never).ok).toBe(false)
    expect(service.rewindPoints(id)).toEqual([])
    expect((await service.chain(subagentStreamId('relay', 'gone'))).missing).toHaveLength(1)
    expect(service.sourceOf(subagentStreamId('nobody', 'a1'))).toBeNull()
  })
})
