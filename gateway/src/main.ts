import { runCli } from './cli'

/**
 * The bundle's entry: the process, handed to the commands (cli.ts). The exit
 * code is set rather than forced, so output is written out whole; a fallback
 * exit follows if something still holds the loop open (a stream that would
 * not close in time).
 */

const write = (stream: NodeJS.WriteStream) => (text: string): void => {
  stream.write(text.endsWith('\n') ? text : `${text}\n`)
}

const code = await runCli(process.argv.slice(2), {
  env: process.env,
  out: write(process.stdout),
  err: write(process.stderr),
  onSignal: (signal, handler) => void process.on(signal, handler)
})

process.exitCode = code
setTimeout(() => process.exit(code), 10_000).unref()
