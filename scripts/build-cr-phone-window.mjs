// Build the native window placement helper on macOS. As with cr-listen, a
// source checkout without clang still works; Mac CI and release use --require.
import { execFileSync } from 'node:child_process'
import { constants, accessSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('../resources/cr-phone-window/', import.meta.url))
const binary = path.join(dir, 'cr-phone-window')
const core = path.join(dir, 'window-operation.c')
const flags = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-mmacosx-version-min=11.0']
const mode = process.argv[2]

function xcrun(...args) {
  execFileSync('xcrun', args, { stdio: 'inherit' })
}

function requireBinary(file) {
  accessSync(file, constants.X_OK)
  for (const arch of ['arm64', 'x86_64']) xcrun('lipo', file, '-verify_arch', arch)
}

function buildAndVerify() {
  // Compile beside the final executable so a successful build replaces it atomically.
  const scratch = mkdtempSync(path.join(dir, '.build-'))
  try {
    if (mode === '--test') {
      const test = path.join(scratch, 'transaction-tests')
      xcrun('clang', ...flags, core, path.join(dir, 'cr-phone-window.test.c'), '-o', test)
      execFileSync(test, { stdio: 'inherit' })
      return
    }
    const output = path.join(scratch, 'cr-phone-window')
    xcrun('clang', ...flags, '-O2', '-arch', 'arm64', '-arch', 'x86_64', core,
      path.join(dir, 'cr-phone-window.c'), '-framework', 'ApplicationServices', '-o', output)
    requireBinary(output)
    renameSync(output, binary)
    process.stdout.write('cr-phone-window: built for arm64 and x86_64\n')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.platform === 'darwin') {
  try {
    if (mode === '--require') requireBinary(binary)
    else buildAndVerify()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`cr-phone-window: ${message}\n`)
    if (mode) process.exitCode = 1
    else process.stderr.write('Window placement is unavailable until built with the macOS Command Line Tools.\n')
  }
}
