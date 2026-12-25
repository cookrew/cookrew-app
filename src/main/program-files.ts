/**
 * The files a program's name can be in a folder of PATH. Windows runs `codex` as
 * codex.exe or codex.cmd (npm writes a bare `codex` beside it, for Git Bash);
 * elsewhere the name is the file. A check for the bare name alone said every tool on
 * a Windows PC was missing, just installed or not.
 */
export const programFiles = (name: string, platform: string = process.platform): readonly string[] =>
  platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name]
