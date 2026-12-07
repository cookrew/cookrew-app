import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findPwsh, powerShellQuote, probePolicy, relaxesPolicy, windowsEnv, windowsPaneArgs, windowsPowerShell } from '../src/main/windows-panes'

/**
 * THE RUNNER'S PANES (W3, native/WINDOWS-W3.md): real ConPTY panes through
 * node-pty's win32 prebuild, started as the MyGo daemon starts them
 * (windows-panes.ts). Off Windows this file skips; the logic is
 * windows-panes.test.ts's.
 */

const onWindows = process.platform === 'win32'

/** A pane as the daemon runs one: what it printed, once it exited (ConPTY's last output may trail the exit). */
async function pane(file: string, args: string[], extraPath?: string): Promise<{ out: string; code: number }> {
  const pty = await import('node-pty')
  // The system's Path comes first in the spread, this PATH after it: windowsEnv keeps the later value.
  const env = windowsEnv({ ...process.env, ...(extraPath ? { PATH: `${extraPath};${process.env.PATH ?? ''}` } : {}) })
  return new Promise((resolve, reject) => {
    const proc = pty.spawn(file, args, { name: 'xterm-256color', cols: 160, rows: 40, cwd: tmpdir(), env })
    let out = ''
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error(`the pane did not exit: ${JSON.stringify(out)}`))
    }, 90_000)
    proc.onData((data) => {
      out += data
    })
    proc.onExit(({ exitCode }) => {
      clearTimeout(timer)
      setTimeout(() => resolve({ out, code: exitCode }), 750)
    })
  })
}

const shells = onWindows ? [...new Set([findPwsh(process.env), windowsPowerShell(process.env)].filter((s): s is string => s !== null))] : []

// vitest runs under the runner's PowerShell 7, whose PSModulePath names its own modules
// first: Windows PowerShell 5.1 started from here then loads 7's Microsoft.PowerShell.Security
// and fails ("the module could not be loaded"). Unset, each starts on its own defaults, as from
// Explorer (where Cookrew.exe starts).
if (onWindows) delete process.env.PSModulePath

describe.skipIf(!onWindows)('panes on the Windows runner', () => {
  it('start PowerShell 7 where it is installed', () => {
    const installed = path.win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
    if (!existsSync(installed)) return
    expect(findPwsh(process.env)).toMatch(/pwsh\.exe$/i)
  })

  for (const shell of shells) {
    describe(path.basename(shell), () => {
      const node = powerShellQuote(process.execPath)
      // One program writes through the console (node's stdout on a console), the other
      // writes UTF-8 bytes to the handle, which the console reads in its code page.
      const chinese = `& ${node} -e ${powerShellQuote("process.stdout.write('你好\\n')")}; & ${node} -e ${powerShellQuote("require('fs').writeSync(1, Buffer.from('世界\\n'))")}`

      it('shows Chinese a program prints, through the console or as UTF-8 bytes', async () => {
        const { out } = await pane(shell, windowsPaneArgs(chinese))
        expect(out).toContain('你好')
        expect(out).toContain('世界')
        // What the pane fixes: without its UTF-8 console the bytes are read in the OEM code page.
        const bare = await pane(shell, ['-NoLogo', '-Command', chinese])
        console.log(`${path.basename(shell)} without the UTF-8 console: bytes ${bare.out.includes('世界') ? 'intact' : 'garbled'}`)
      })

      const dir = mkdtempSync(path.join(tmpdir(), 'w3-shim-'))
      // npm's .ps1 shim, as `npm i -g` writes one: a local, unsigned script on PATH.
      writeFileSync(path.join(dir, 'w3shim.ps1'), "Write-Output \"shim-ran:$($args -join ',')\"\r\n")
      const policy = (value: string): void => {
        // -ExecutionPolicy Bypass is this one process's: under AllSigned (the last case sets it)
        // PowerShell cannot load its own Security module, so the setter itself would be refused
        // ("AuthorizationManager check failed") and the policy never put back. The process's
        // Bypass then makes the setter report "overridden at a more specific scope" as an error
        // although it set CurrentUser: what was set is read back instead.
        const set = `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy ${value} -Force -ErrorAction SilentlyContinue; if ((Get-ExecutionPolicy -Scope CurrentUser) -ne '${value}') { exit 1 }`
        execFileSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', set], { windowsHide: true })
      }
      afterAll(() => {
        policy('Undefined')
        rmSync(dir, { recursive: true, force: true })
      })

      it('runs an npm .ps1 shim where the policy is Restricted, and only by taking RemoteSigned', async (context) => {
        policy('Restricted')
        const probe = probePolicy(shell)
        if (probe?.scopes.MachinePolicy !== 'Undefined' || probe.scopes.UserPolicy !== 'Undefined') context.skip()
        expect(probe?.effective).toBe('Restricted')
        expect(relaxesPolicy(probe)).toBe(true)
        const ran = await pane(shell, windowsPaneArgs('w3shim', ['ok'], { relax: true }), dir)
        expect(ran.out).toContain('shim-ran:ok')
        const refused = await pane(shell, windowsPaneArgs('w3shim', ['ok']), dir)
        expect(refused.out).not.toContain('shim-ran:ok')
      })

      it('leaves AllSigned as it is: the unsigned shim stays refused', async () => {
        policy('AllSigned')
        const probe = probePolicy(shell)
        // Under AllSigned PowerShell 7 on the runner cannot load its own Security module, so the
        // probe may not read the policy at all (null). Either way the pane must not relax it.
        if (probe !== null) expect(probe.effective).toBe('AllSigned')
        expect(relaxesPolicy(probe)).toBe(false)
        const refused = await pane(shell, windowsPaneArgs('w3shim', ['ok'], { relax: relaxesPolicy(probe) }), dir)
        expect(refused.out).not.toContain('shim-ran:ok')
      })
    })
  }
})
