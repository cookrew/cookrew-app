/**
 * THE INSTALL LINES FOR WINDOWS, where a pane runs PowerShell (main/windows-panes.ts)
 * and `curl … | bash` is nothing it can run (owner 2026-12-26).
 *
 * Each vendor's own Windows installer where it has one, in a PowerShell of its own:
 * they end a failure with `exit`, which piped into the pane's own shell would close
 * the pane and take the reason with it. The line runs the same from cmd. Where there
 * is no installer (OpenCode without npm, Magpie) the release's own file goes where the
 * others put theirs, `~\.local\bin`, fetched with the curl.exe Windows has: PowerShell
 * 5.1 takes minutes to draw the progress of a download this large.
 *
 * Whole lines, compared character for character (route-lines.ts · FIRST_RUN_LINES).
 */
const installer = (url: string): string => `powershell -NoProfile -Command "irm ${url} | iex"`

const BIN = '$HOME\\.local\\bin'
const intoBin = (url: string, file: string): string => `New-Item -ItemType Directory -Force "${BIN}" | Out-Null; curl.exe -fL ${url} -o "${file}"`

export const WINDOWS_INSTALL = {
  claude: installer('https://claude.ai/install.ps1'),
  codex: installer('https://chatgpt.com/codex/install.ps1'),
  pi: installer('https://pi.dev/install.ps1'),
  agy: installer('https://antigravity.google/cli/install.ps1'),
  devin: installer('https://cli.devin.ai/install.ps1'),
  ollama: installer('https://ollama.com/install.ps1'),
  opencodeNpm: 'npm i -g @opencode/cli',
  chromePage: 'start https://www.google.com/chrome/',
  almaPage: 'start https://alma.chat'
} as const

export type WindowsArch = 'x64' | 'arm64'
export const windowsArch = (arch: string | null | undefined): WindowsArch => (arch === 'arm64' ? 'arm64' : 'x64')

/** OpenCode from its release, for a PC with no npm. */
export const windowsOpencodeLine = (arch: WindowsArch): string =>
  `${intoBin(`https://github.com/anomalyco/opencode/releases/latest/download/opencode-windows-${arch}.zip`, '$env:TEMP\\opencode.zip')}; Expand-Archive -Force "$env:TEMP\\opencode.zip" "${BIN}"`

/** Magpie has no installer for a Windows terminal: its app is one file, and takes the same commands. */
export const windowsMagpieLine = (arch: WindowsArch): string =>
  intoBin(`https://github.com/yetone/magpie-releases/releases/latest/download/magpie-windows-${arch === 'arm64' ? 'arm64' : 'amd64'}.exe`, `${BIN}\\magpie.exe`)

export const WINDOWS_LINES: readonly string[] = [
  ...Object.values(WINDOWS_INSTALL),
  ...(['x64', 'arm64'] as const).flatMap((arch) => [windowsOpencodeLine(arch), windowsMagpieLine(arch)])
]
