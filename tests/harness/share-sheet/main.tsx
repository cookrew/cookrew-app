// QA HARNESS: the real ShareSheet over three fake turns, in a plain browser.
//
// The sheet needs a card's stream pager, which the browser demo does not have,
// so this page mounts it directly with fake rows and blocks. Used by the
// publish profile's "a turn shared as a picture" verify recipe:
//
//   npx vite --config tests/harness/share-sheet/vite.config.mjs
//   open http://127.0.0.1:5397/   (drive it over CDP; see the recipe)
//
// Not part of the app: nothing imports it, and the CSS it relies on is the
// sheet's own.
import { createRoot } from 'react-dom/client'
import { ShareSheet } from '../../../src/renderer/src/share/ShareSheet'
import type { TraceBlock } from '../../../src/shared/trace-blocks'
import type { CheckpointRow } from '../../../src/renderer/src/stream/stream-rows'
import type { StreamPager, StreamWindow } from '../../../src/renderer/src/stream/stream-pager'

const now = Date.now()
const block = (index: number, prompt: string, reply: string, extra: Partial<TraceBlock> = {}): TraceBlock => ({
  id: `b${index}`, index, prompt, reply, activity: [], startedAt: now - 60_000, endedAt: now, final: true, ...extra
})
const blocks: TraceBlock[] = [
  block(1, 'Why is CI red on main?', 'It was a **flaky** test.\n\n```\nnpm test -- --run\n```\n\nTwo more runs were green.', {
    activity: [
      { tool: 'Bash', args: 'gh run list', result: '…', at: 40 },
      { tool: 'Read', args: 'tests/x.test.ts', result: '…', at: 90 }
    ],
    images: [{} as never],
    added: [{ at: 150, calls: 2, thoughts: 0, text: 'and check the docs page too' }]
  }),
  block(2, 'Then open /Users/drej/workspace/cookrew-dev/README.md and summarise it.', '- one\n- two\n\n> quoted line\n\n| a | b |\n|---|---|\n| 1 | 2 |'),
  block(3, 'Ship it', 'Done — `0.6.110` is on the feed.')
]
const rows: CheckpointRow[] = blocks.map((b) => ({ index: b.index, id: b.id, promptHead: b.prompt.split('\n')[0], title: b.prompt.split('\n')[0], compacted: false, rolledBack: false }))
const pager: StreamPager = {
  identities: rows.map((r) => r.index),
  total: rows.length,
  around: async (ordinal, limit = 20): Promise<StreamWindow> => ({ blocks: blocks.filter((b) => Math.abs(b.index - ordinal) < limit), total: blocks.length, render: 'replay' }),
  after: async (ordinal, limit = 20): Promise<StreamWindow> => ({ blocks: blocks.filter((b) => b.index > ordinal).slice(0, limit), total: blocks.length, render: 'live' }),
  tail: async (limit = 20): Promise<StreamWindow> => ({ blocks: blocks.slice(-limit), total: blocks.length, render: 'live' })
}

createRoot(document.getElementById('root')!).render(
  <ShareSheet terminalId="fake" agentName="Alma" harness="Claude" rows={rows} pager={pager} liveTail={null} inView={2} onClose={() => (window as unknown as { closed: boolean }).closed = true} />
)
