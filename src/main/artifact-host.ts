import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { activeBrowserTab, browserTabs, type BrowserNodeData, type BrowserTab, type FileFacts, type TerminalNodeData } from '../shared/model'
import { ArtifactError, type ArtifactBook } from './artifact-book'
import type { ArtifactHandoffs } from './artifact-handoffs'
import { runArtifactTool, toolError, type ArtifactCaller, type ArtifactHost } from './artifact-tools'
import type { EventActor } from './event-log'
import type { WorkspaceStore } from './store'
import { ticketOpensOf } from './ticket-opens'

/**
 * THE ARTIFACT TOOLS ON THIS MACHINE'S CANVAS (artifact-tools.ts asks; this
 * answers): who the calling pane is, which of its files it may publish, and
 * the card that shows an artifact's newest version.
 *
 * The card is a file artifact's card (file-artifacts.ts) with `artifact` set:
 * one tab on the version's stored file. A new version points the same card at
 * the new file and is logged as the agent's change, so it lands in the HITL
 * box as "changed" like any page an agent changed.
 */

/** The largest file published from a path. */
export const PUBLISH_FILE_MAX = 1024 * 1024 * 1024

export interface ArtifactHostDeps {
  readonly store: WorkspaceStore
  readonly book: ArtifactBook
  readonly handoffs?: ArtifactHandoffs
  readonly withCreator: (node: BrowserNodeData) => BrowserNodeData
  readonly person: () => string
  readonly machine: () => string
  readonly harnessOf: (command: string) => string | null
  /** A room's members by user id, on a sandbox holding one; null elsewhere (artifact-tools.ts · recipients). */
  readonly recipients?: () => Promise<readonly string[] | null>
}

export interface LocalArtifactHost extends ArtifactHost {
  callerOf(me: TerminalNodeData, actor: EventActor | null): ArtifactCaller & { readonly actor: EventActor | null; readonly cwd: string; readonly madeBy: string | null }
  /** One tool call from the CLI socket: the answer, or the error as the tool's answer. */
  run(input: { me: TerminalNodeData; actor: EventActor | null; tool: string; input: Record<string, unknown>; signal?: AbortSignal }): Promise<{ isError: boolean; result: Record<string, unknown> }>
}

type LocalCaller = ArtifactCaller & { readonly actor?: EventActor | null; readonly cwd?: string; readonly madeBy?: string | null }

/** Where a version came from, kept once foreign: a version from elsewhere makes the whole artifact so. */
export function artifactFrom(caller: { readonly via?: 'local' | 'remote'; readonly madeBy?: string | null }, held?: 'remote' | 'member'): 'remote' | 'member' | undefined {
  if (held) return held
  if (caller.via === 'remote') return 'remote'
  return caller.madeBy ? 'member' : undefined
}

const inside = (root: string, file: string): boolean => file === root || file.startsWith(`${root}${path.sep}`)

export function createArtifactHost(deps: ArtifactHostDeps): LocalArtifactHost {
  const { store, book } = deps

  const asActor = <T>(actor: EventActor | null | undefined, fn: () => T): T => (actor ? store.withOpContext({ actor }, fn) : fn())

  /**
   * A line from the agent to its artifact, whichever canvas is in front: the card is the agent's in
   * the chat page only while wired to it. A new version wires it too, so a card published while its
   * line could not be made, or by another agent, is the publisher's from then on.
   */
  const wire = (agentId: string, cardId: string): void => {
    try {
      if (!store.nodeAcrossWorkspaces(agentId)) return
      store.connectAcross(agentId, cardId)
    } catch {
      // A missing line is no reason to fail the publish.
    }
  }

  const host: LocalArtifactHost = {
    book,
    ...(deps.handoffs ? { handoffs: deps.handoffs } : {}),
    ...(deps.recipients ? { recipients: deps.recipients } : {}),
    person: deps.person,
    machine: deps.machine,

    callerOf(me, actor) {
      const workspaceId = store.ownerOf(me.id) ?? store.focusedId
      const workspaceName = store.list().workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId
      return { id: me.id, name: me.name, workspaceId, workspaceName, harness: deps.harnessOf(me.command), actor, cwd: me.cwd, madeBy: me.madeBy ?? null }
    },

    readable(caller: LocalCaller, file) {
      const state = store.workspaceState(caller.workspaceId)
      const base = caller.cwd ?? state.dir ?? ''
      let real: string
      try {
        real = realpathSync(path.resolve(base, file))
      } catch {
        throw new ArtifactError('invalid', `No file at ${JSON.stringify(file)}.`)
      }
      const roots = [state.dir, ...(state.dirs ?? []), caller.cwd]
        .filter((dir): dir is string => typeof dir === 'string' && dir !== '')
        .flatMap((dir) => {
          try {
            return [realpathSync(dir)]
          } catch {
            return []
          }
        })
      if (!roots.some((root) => inside(root, real))) {
        throw new ArtifactError('refused', 'That file is outside your workspace; copy it into the workspace first.')
      }
      const facts = statSync(real)
      if (!facts.isFile()) throw new ArtifactError('invalid', 'That is not a file.')
      if (facts.size > PUBLISH_FILE_MAX) throw new ArtifactError('invalid', 'That file is over 1 GB.')
      return real
    },

    show(caller: LocalCaller, record, version, file) {
      const url = pathToFileURL(file).href
      const facts: FileFacts = { name: version.name, size: version.size, hash: version.sha256, mime: version.mime }
      const held = record.meta.cardId ? store.nodeAcrossWorkspaces(record.meta.cardId) : undefined
      const was = held?.node.kind === 'browser' ? held.node.artifact?.from : undefined
      const from = artifactFrom(caller, was)
      // A ticket's table is read here, where the file is, so no device has to fetch the page to learn it.
      const opens = ticketOpensOf(file, version.name, version.size)
      const artifact = { id: record.meta.id, version: version.n, ...(from ? { from } : {}), ...(opens ? { opens } : {}) }
      if (held && held.workspaceId === record.meta.workspaceId && held.node.kind === 'browser') {
        const node = held.node
        const active = activeBrowserTab(node)
        const tabs = browserTabs(node).map((tab) => (tab.id === active?.id ? { ...tab, url, title: record.meta.title } : tab))
        const same = node.artifact?.version === version.n && node.url === url
        asActor(caller.actor, () => {
          store.updateNodeAcrossWorkspacesUnsafe(node.id, { name: record.meta.title, url, tabs, file: facts, artifact })
          if (!same) store.recordEventIn(record.meta.workspaceId, 'browser.navigated', node.id, record.meta.title, `v${version.n}`)
        })
        wire(caller.id, node.id)
        return { cardId: node.id, cardName: record.meta.title }
      }
      const anchor = store.nodeAcrossWorkspaces(caller.id)?.node
      const tab: BrowserTab = { id: randomUUID(), url, title: record.meta.title }
      const node: BrowserNodeData = {
        kind: 'browser',
        id: randomUUID(),
        name: record.meta.title,
        url,
        tabs: [tab],
        activeTabId: tab.id,
        pinned: true,
        file: facts,
        artifact,
        position: { x: (anchor?.position.x ?? 0) + (anchor?.size.width ?? 640) + 80, y: anchor?.position.y ?? 0 },
        size: { width: 720, height: 560 }
      }
      const added = asActor(caller.actor, () => store.addNodeToWorkspace(record.meta.workspaceId, deps.withCreator(node)))
      wire(caller.id, added.id)
      book.setCard(record.meta.id, added.id)
      return { cardId: added.id, cardName: added.name }
    },

    async run({ me, actor, tool, input, signal }) {
      try {
        const caller = host.callerOf(me, actor)
        const result = await runArtifactTool(host, caller, tool, input, { readFile: (f) => readFileSync(f), now: Date.now, ...(signal ? { signal } : {}) })
        return { isError: false, result }
      } catch (error) {
        if (!(error instanceof ArtifactError)) console.error('[cookrew] artifact tool failed:', error)
        return { isError: true, result: toolError(error) }
      }
    }
  }
  return host
}
