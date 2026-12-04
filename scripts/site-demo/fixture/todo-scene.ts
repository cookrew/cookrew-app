// THE TODO SCENE (?todos on the fixture): the demo cast's agents keep their
// todo lists while they work, and the board's box at the top right takes
// each change. Every step is a transcript line in its harness's own format
// (Claude's TaskCreate / its "Task #N created" result / TaskUpdate and
// TodoWrite, Codex's update_plan), handed to the demo api, which reads it
// with the main process's parser (shared/agent-todos.ts).
type Hooks = { __demoTodoLines?: (id: string, lines: readonly string[]) => void; __demoTodoReset?: () => void }

const stamp = (): string => new Date().toISOString()
const json = (rec: unknown): string => JSON.stringify(rec)
let call = 0

/** Claude: TaskCreate for each subject, each answered with its number. */
function claudeTasks(first: number, tasks: readonly [string, string][]): string[] {
  return tasks.flatMap(([subject, activeForm], i) => {
    const id = `toolu_demo_${++call}`
    return [
      json({ type: 'assistant', timestamp: stamp(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'TaskCreate', input: { subject, description: subject, activeForm } }] } }),
      json({ type: 'user', timestamp: stamp(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Task #${first + i} created successfully: ${subject}` }] } }),
    ]
  })
}

const claudeUpdate = (taskId: number, status: string): string =>
  json({ type: 'assistant', timestamp: stamp(), message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_demo_${++call}`, name: 'TaskUpdate', input: { taskId: String(taskId), status } }] } })

const claudeTodoWrite = (todos: readonly [string, string, string][]): string =>
  json({
    type: 'assistant',
    timestamp: stamp(),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_demo_${++call}`, name: 'TodoWrite', input: { todos: todos.map(([content, status, activeForm]) => ({ content, status, activeForm })) } }] },
  })

const codexPlan = (steps: readonly [string, string][]): string =>
  json({ type: 'response_item', timestamp: stamp(), payload: { type: 'function_call', name: 'update_plan', call_id: `call_demo_${++call}`, arguments: JSON.stringify({ plan: steps.map(([step, status]) => ({ step, status })) }) } })

const REVIEW = ['Read the API diff since 2.3', 'Flag breaking changes', 'Write the review notes'] as const
const plan = (doing: number): [string, string][] => REVIEW.map((s, i) => [s, i < doing ? 'completed' : i === doing ? 'in_progress' : 'pending'])

const DOCS: [string, string][] = [
  ['Draft the 2.4 upgrade guide', 'Drafting the 2.4 upgrade guide'],
  ['Update the CLI reference', 'Updating the CLI reference'],
  ['Check every code sample runs', 'Checking every code sample'],
]
const docs = (doing: number): [string, string, string][] => DOCS.map(([c, a], i) => [c, i < doing ? 'completed' : i === doing ? 'in_progress' : 'pending', a])

/** [seconds from the start, agent, lines]. */
const STEPS: readonly [number, string, () => string[]][] = [
  [
    0.8,
    'rr-planner',
    () =>
      claudeTasks(1, [
        ['Draft the 2.4 changelog', 'Drafting the changelog'],
        ['Get the API diff reviewed', 'Waiting on the API review'],
        ['Check the release notes page', 'Checking the notes page'],
        ['Tag and publish 2.4.0', 'Tagging 2.4.0'],
      ]),
  ],
  [2.6, 'rr-planner', () => [claudeUpdate(1, 'in_progress')]],
  [4.5, 'rr-reviewer', () => [codexPlan(plan(0))]],
  [7, 'ds-writer', () => [claudeTodoWrite(docs(0))]],
  [10, 'rr-planner', () => [claudeUpdate(1, 'completed'), claudeUpdate(2, 'in_progress')]],
  [13, 'rr-reviewer', () => [codexPlan(plan(1))]],
  [16, 'ds-writer', () => [claudeTodoWrite(docs(1))]],
  [19, 'rr-reviewer', () => [codexPlan(plan(2))]],
  [23, 'rr-reviewer', () => [codexPlan(plan(3))]],
  [25, 'rr-planner', () => [claudeUpdate(2, 'completed'), claudeUpdate(3, 'in_progress')]],
]

let timers: number[] = []

export function playTodoScene(): void {
  const hooks = window as unknown as Hooks
  for (const t of timers) window.clearTimeout(t)
  hooks.__demoTodoReset?.()
  timers = STEPS.map(([at, id, lines]) => window.setTimeout(() => hooks.__demoTodoLines?.(id, lines()), at * 1000))
}

/** A small control outside the app, bottom left: plays the scene again. */
export function todoSceneButton(): void {
  const b = document.createElement('button')
  b.textContent = '▶ replay agent todos'
  b.setAttribute('data-demo-control', 'todos')
  Object.assign(b.style, {
    position: 'fixed', left: '12px', bottom: '12px', zIndex: '9999', padding: '6px 10px', font: '12px/1 ui-monospace, monospace',
    border: '2px solid #2d2a20', background: '#fffef5', boxShadow: '2px 2px 0 #2d2a20', cursor: 'pointer',
  })
  b.onclick = playTodoScene
  document.body.appendChild(b)
}
