import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCli } from './cli'

/**
 * The bundle's entry: the process, handed to the commands (cli.ts). The exit
 * code is set rather than forced, so piped output (--licenses) is written out
 * whole; a fallback exit follows if something still holds the loop open.
 */

const write = (stream: NodeJS.WriteStream) => (text: string): void => {
  stream.write(text.endsWith('\n') ? text : `${text}\n`)
}

const code = await runCli(process.argv.slice(2), {
  env: process.env,
  out: write(process.stdout),
  err: write(process.stderr),
  // The bundle's own folder: a turnserver shipped beside it is found there.
  bundleDir: path.dirname(fileURLToPath(import.meta.url)),
  onSignal: (signal, handler) => {
    process.on(signal, handler)
    return () => void process.off(signal, handler)
  }
})

process.exitCode = code
setTimeout(() => process.exit(code), 3_000).unref()
