import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { ArtifactBook, ArtifactRecord } from '../src/main/artifact-book'
import { createArtifactHost } from '../src/main/artifact-host'
import type { WorkspaceStore } from '../src/main/store'
import type { ArtifactVersion } from '../src/shared/artifact-book'
import type { BrowserNodeData } from '../src/shared/model'

describe('artifact card updates', () => {
  it.each([undefined, []])('updates a card with legacy tabs %s', (tabs) => {
    const node: BrowserNodeData = {
      kind: 'browser', id: 'card-1', name: 'Old', url: 'file:///old',
      position: { x: 0, y: 0 }, size: { width: 720, height: 560 }, tabs
    }
    const update = vi.fn()
    const recordEvent = vi.fn()
    const store = {
      nodeAcrossWorkspaces: () => ({ node, workspaceId: 'w1' }),
      updateNodeAcrossWorkspacesUnsafe: update,
      recordEventIn: recordEvent
    } as unknown as WorkspaceStore
    const host = createArtifactHost({
      store, book: {} as ArtifactBook, withCreator: (card) => card,
      person: () => 'owner', machine: () => 'machine', harnessOf: () => null
    })
    const version: ArtifactVersion = { n: 2, sha256: 'hash', name: 'doc.html', mime: 'text/html', size: 10, by: 'Atlas', at: 1 }
    const record: ArtifactRecord = {
      meta: { id: 'a_1', title: 'Doc', kind: 'html', workspaceId: 'w1', cardId: node.id, createdBy: 'Atlas', createdAt: 0 },
      versions: [version]
    }
    const file = path.resolve('doc.html')
    const url = pathToFileURL(file).href

    expect(host.show({ id: 'agent', name: 'Atlas', workspaceId: 'w1', workspaceName: 'Work', harness: null }, record, version, file))
      .toEqual({ cardId: 'card-1', cardName: 'Doc' })
    expect(update).toHaveBeenCalledWith('card-1', {
      name: 'Doc', url, tabs: [{ id: 'card-1-tab-0', url, title: 'Doc' }],
      file: { name: 'doc.html', size: 10, hash: 'hash', mime: 'text/html' },
      artifact: { id: 'a_1', version: 2 }
    })
    expect(recordEvent).toHaveBeenCalledWith('w1', 'browser.navigated', 'card-1', 'Doc', 'v2')
  })
})
