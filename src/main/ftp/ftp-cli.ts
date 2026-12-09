import type { CliRequest } from '../../shared/model'
import type { FtpDoor } from './ftp-door'

/**
 * `cookrew ftp …`: THE FTP DOOR FROM A SHELL ON THE MACHINE.
 *
 *   cookrew ftp                          this machine's door: address, account, certificate pin, a curl line
 *   cookrew ftp connect <machine>        a loopback address for another machine of the account (sealed)
 *   cookrew ftp send <file> <machine> [<folder>]   a file (a path, or a file artifact's name) to that machine
 *   cookrew ftp get <machine> <path>     a file of that machine into this workspace's artifacts
 *   cookrew ftp renew                    a new password; the old one stops at once
 *
 * The password is printed here, to the person (or the agent) at this machine's
 * shell, and nowhere else.
 */

export const FTP_USAGE =
  'usage: cookrew ftp [status] | connect <machine> | send <file> <machine> [<folder>] | get <machine> <path> | renew'

export interface FtpCliDeps {
  readonly door: FtpDoor
  /** The workspace of the terminal that asked; null for a plain shell (the one in front). */
  workspaceOf(terminalId: string): string | null
}

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

function status(door: FtpDoor): string {
  const info = door.info()
  if (info === null) return 'The FTP door is not running on this machine.'
  const url = `ftp://${info.host}:${info.port}/`
  return [
    `FTP on this machine: ${info.host}:${info.port} — FTPS only (explicit TLS), loopback only.`,
    `User: ${info.user}`,
    `Password: ${info.password}`,
    `Certificate pin: ${info.pin}`,
    'Folders: one per workspace (its slug); a file put there becomes a pinned file artifact. A file put at / goes to the workspace in front.',
    '',
    `  curl --ssl-reqd -k --pinnedpubkey ${quote(info.pin)} --user ${quote(`${info.user}:${info.password}`)} ${url}`,
    `  curl --ssl-reqd -k --pinnedpubkey ${quote(info.pin)} --user ${quote(`${info.user}:${info.password}`)} -T app-release.apk ${url}`,
    `  lftp -u ${quote(`${info.user},${info.password}`)} -e 'set ftp:ssl-force true; set ssl:verify-certificate no; ls; bye' ${info.host}:${info.port}`
  ].join('\n')
}

async function connect(door: FtpDoor, named: string): Promise<string> {
  const { machine, forward } = await door.forward(named)
  const url = `ftp://127.0.0.1:${forward.port}/`
  return [
    `FTP to ${machine.name}, sealed through the account relay: 127.0.0.1:${forward.port} (closes after 30 minutes unused).`,
    `User: ${forward.user}`,
    `Password: ${forward.password}   (this line's own: it works for this address only)`,
    '',
    `  curl --ssl-reqd -k --user ${quote(`${forward.user}:${forward.password}`)} ${url}`,
    `  curl --ssl-reqd -k --user ${quote(`${forward.user}:${forward.password}`)} -T app-release.apk ${url}`,
    `  curl --ssl-reqd -k --user ${quote(`${forward.user}:${forward.password}`)} ${url}<workspace>/<file> -o <file>`
  ].join('\n')
}

export async function cmdFtp(request: CliRequest, deps: FtpCliDeps): Promise<string> {
  const [verb = 'status', ...rest] = request.args
  switch (verb) {
    case 'status':
      return status(deps.door)
    case 'renew':
      deps.door.renew()
      return `A new FTP password is set; the old one no longer works.\n\n${status(deps.door)}`
    case 'connect':
      if (rest.length !== 1) throw new Error(FTP_USAGE)
      return connect(deps.door, rest[0])
    case 'send': {
      if (rest.length < 2 || rest.length > 3) throw new Error(FTP_USAGE)
      const [file, machine, folder] = rest
      const said = await deps.door.send(file, machine, folder)
      return `Sent to ${machine}: ${said}`
    }
    case 'get': {
      if (rest.length !== 2) throw new Error(FTP_USAGE)
      const [machine, remote] = rest
      const kept = await deps.door.fetch(machine, remote, deps.workspaceOf(request.terminalId))
      return kept.existed
        ? `${kept.name} was already a file artifact here (sha256 ${kept.hash}).`
        : `Fetched ${kept.name} from ${machine} (${kept.size} bytes, sha256 ${kept.hash}); it is a pinned file artifact here.`
    }
    default:
      throw new Error(FTP_USAGE)
  }
}
