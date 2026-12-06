import type { Server } from 'node:http'
import type { Snapshot } from './local.mjs'

export function createLocalNoteServer(options: {
  data: string
  assets?: string
  browserOnly?: boolean
  agentIds?: (doc: string) => Record<string, string>
  saveCloud?: (snapshot: Snapshot) => Promise<{ status: number; body: { id?: string; url?: string; msg?: string } }>
}): Server
