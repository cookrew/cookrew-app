import { fileURLToPath } from 'node:url'
import { createLocalNoteServer } from './server.mjs'

const port = Number(process.env.PORT ?? 5410)
const data = process.env.NOTE_DATA ?? fileURLToPath(new URL('./data', import.meta.url))
createLocalNoteServer({ data, browserOnly: process.env.NOTE_MODE === 'browser' }).listen(port, '127.0.0.1', () => {
  console.log(`note on http://127.0.0.1:${port}/d/demo`)
})
