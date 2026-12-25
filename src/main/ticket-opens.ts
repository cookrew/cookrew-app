import { closeSync, openSync, readSync } from 'node:fs'

/**
 * THE TABLE A TICKET NAMES, READ ONCE WHERE THE TICKET IS PUBLISHED.
 *
 * A ticket is a small page whose head names a table at the site's table app
 * (note-site/host-kit.mjs · ticketHtml). Every device used to fetch the page's
 * bytes to read that one line (native/app/ticket_open.go), and a phone away
 * from the computer's network cannot always fetch them: the card stood at
 * "opening" and no table came. So the computer that holds the file reads the
 * line when the version is shown, and the card carries the address.
 *
 * The pattern is the one native/app/ticket_open.go checks again before it
 * shows anything: change both together.
 */
const TABLE = 'https://cookrew\\.dev/app/table#[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(?:[0-9a-f]{64}|[a-z0-9]{12})'
const META = new RegExp(`<meta name="cookrew-opens" content="(${TABLE})">`)

/** How far into a page the line is looked for, and the largest page that is looked into at all. */
const HEAD_MOST = 4096
const TICKET_MOST = 16 << 10

/** The table a page's head names, or undefined. */
export function ticketOpensIn(head: string): string | undefined {
  return META.exec(head.slice(0, HEAD_MOST))?.[1]
}

/** The table the HTML file at `file` names, or undefined: any other file, a large one, one that cannot be read. */
export function ticketOpensOf(file: string, name: string, size: number): string | undefined {
  if (!/\.html?$/i.test(name) || size > TICKET_MOST) return undefined
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const head = Buffer.alloc(HEAD_MOST)
    const read = readSync(fd, head, 0, HEAD_MOST, 0)
    return ticketOpensIn(head.subarray(0, read).toString('utf8'))
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
