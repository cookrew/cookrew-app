import type { Readable, Writable } from 'node:stream'

/**
 * WHAT AN FTP SESSION SEES (ftp-server.ts): a tree of folders and files, and
 * the only three things done to it — list a folder, read a file, write one.
 * No delete, no rename, no folder made: a file artifact is removed in the app.
 */

export interface FtpEntry {
  readonly name: string
  readonly kind: 'dir' | 'file'
  readonly size: number
  readonly mtimeMs: number
}

export interface FtpRead {
  readonly size: number
  readonly stream: Readable
}

/** Where an upload goes. commit() keeps it once every byte is in; discard() throws it away. */
export interface FtpWrite {
  readonly stream: Writable
  commit(): Promise<string>
  discard(): Promise<void>
}

export interface FtpVolume {
  /** The folder's entries; null when there is no such folder. */
  list(dir: readonly string[]): Promise<FtpEntry[] | null>
  /** A file's bytes; null when there is no such file. */
  read(file: readonly string[]): Promise<FtpRead | null>
  /** A place for a file's bytes; a string says why it may not be written there. */
  write(file: readonly string[]): Promise<FtpWrite | string>
}
