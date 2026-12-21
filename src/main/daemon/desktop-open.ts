import { spawn } from 'node:child_process'
import path from 'node:path'

type Operation = 'external' | 'path' | 'reveal'

export function desktopOpenCommand(platform: NodeJS.Platform, operation: Operation, target: string): readonly [string, ...string[]] {
  if (platform === 'linux') return ['/usr/bin/xdg-open', operation === 'reveal' ? path.posix.dirname(target) : target]
  return operation === 'reveal' ? ['/usr/bin/open', '-R', target] : ['/usr/bin/open', target]
}

export async function openDesktop(platform: NodeJS.Platform, operation: Operation, target: string): Promise<void> {
  const [program, ...args] = desktopOpenCommand(platform, operation, target)
  await new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { stdio: 'ignore' })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${path.basename(program)} exited with ${code ?? signal}`))
    })
  })
}
