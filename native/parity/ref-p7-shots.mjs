// The shots ref-p7.mjs takes. Each one's data is what its parity test
// (native/app/p7_*_parity_test.go) hands the Go side: change them together.
//
// steps: ['run', js] (async, `api` = the page's api, `mod(rel)` imports a renderer module) |
//        ['click', css, text?] | ['key', name] | ['type', text] | ['wait', ms]

// The rest frame: a blink or a spin caught mid-way is the shot's clock, not the board.
const still = "document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*, *::before, *::after { animation: none !important; transition: none !important }'; document.head.append(s) })"
const pop = '.cr-board-search, .cr-board-search *, .cr-board-pop, .cr-board-pop *'
const open = [['key', '/'], ['wait', 2500]]
const select = [...open, ['click', '.roster-panel button', 'SELECT'], ['click', '.ags-row', 'Planner']]

// The fork picker's teams (as P3's team-fork) and Planner's checkpoints.
export const teams = `[{ name: 'Release Room', savedAt: 2000, nodeCount: 5, terminalCount: 3 }, { name: 'Docs Site', savedAt: 1000, nodeCount: 2, terminalCount: 1 }]`
export const turns = `[{ index: 1, title: 'Read the merged changes since v1.3', prompt: 'What changed since v1.3?' }, { index: 2, title: null, prompt: 'Draft the v1.4 release notes from the merged changes, grouped by area, with the breaking changes first and a migration note for each' }, { index: 3, title: null, prompt: '' }]`
const fork = [
  ['run', `api.teamList = async () => ${teams}; api.listTurns = async (id) => id === 'rr-planner' ? ${turns} : []`],
  ...open,
  ['click', '.roster-panel button', 'SELECT'],
  ['click', '.ags-row', 'Planner'],
  ['click', '.roster-edit-bar button', 'FORK TEAM']
]

export const shots = {
  // TeamTurnChooser: Planner's mode chip opened on its three checkpoints.
  'team-turns': { early: still, steps: [...fork, ['click', '.tf-mode-chip', 'LATEST'], ['wait', 600]], rects: '.tf-scrim, .tf-scrim *' },
  // ASSEMBLE: the turns become a pick, the first and third ticked.
  'team-assemble': {
    early: still,
    steps: [...fork, ['click', '.tf-mode-chip', 'LATEST'], ['wait', 600], ['click', '.tf-chooser .tf-mode-chip', 'ASSEMBLE'], ['click', '.tf-turn', 'T1'], ['click', '.tf-turn', 'T3']],
    rects: '.tf-scrim, .tf-scrim *'
  },
  // The board at rest: '/' drops it under the header's box.
  'board': { early: still, steps: open, rects: pop },
  // SELECT: rows become checkboxes, the foot becomes SAVE TEAM / FORK TEAM.
  'board-select': { early: still, steps: select, rects: pop },
  // SAVE TEAM: the name bar (TeamSaveBar) under the edit bar.
  'board-save': { early: still, steps: [...select, ['click', '.roster-edit-bar button', 'SAVE TEAM']], rects: pop }
}
