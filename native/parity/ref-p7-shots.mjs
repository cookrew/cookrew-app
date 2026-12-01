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

export const shots = {
  // The board at rest: '/' drops it under the header's box.
  'board': { early: still, steps: open, rects: pop },
  // SELECT: rows become checkboxes, the foot becomes SAVE TEAM / FORK TEAM.
  'board-select': { early: still, steps: select, rects: pop },
  // SAVE TEAM: the name bar (TeamSaveBar) under the edit bar.
  'board-save': { early: still, steps: [...select, ['click', '.roster-edit-bar button', 'SAVE TEAM']], rects: pop }
}
