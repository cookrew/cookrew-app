import { EventEmitter } from 'node:events'
import { closeSync, fstatSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isMainThread } from 'node:worker_threads'
import { describe, expect, it, vi } from 'vitest'
import {
  spawnStorageGcWorker,
  sweepStorageInWorker,
  type StorageGcWorker
} from '../src/main/storage-gc-worker'
import type { SweepResult } from '../src/main/storage-gc-scan'

class FakeWorker extends EventEmitter implements StorageGcWorker {
  postMessage = vi.fn()
  unref = vi.fn()
}

const RESULT: SweepResult = {
  remove: [],
  bytes: 0,
  kept: { live: 2, withinGrace: 3 },
  applied: true,
  skipped: [],
  failed: [],
  residue: [],
  residueBytes: 0
}

describe('sweepStorageInWorker', () => {
  it('hands the scan to a worker and resolves its result', async () => {
    const worker = new FakeWorker()
    const pending = sweepStorageInWorker('/out/storage-gc-worker.js', { apply: true }, () => worker)

    expect(worker.postMessage).toHaveBeenCalledWith({ apply: true })
    expect(worker.unref).toHaveBeenCalledOnce()
    worker.emit('message', { ok: true, value: RESULT })
    await expect(pending).resolves.toEqual(RESULT)
  })

  it('rejects a worker failure instead of falling back to a main-thread scan', async () => {
    const worker = new FakeWorker()
    const pending = sweepStorageInWorker('/out/storage-gc-worker.js', { apply: true }, () => worker)

    worker.emit('error', new Error('worker unavailable'))
    await expect(pending).rejects.toThrow('worker unavailable')
    expect(worker.postMessage).toHaveBeenCalledOnce()
  })

  it('rejects a clean exit that never produced a result', async () => {
    const worker = new FakeWorker()
    const pending = sweepStorageInWorker('/out/storage-gc-worker.js', { apply: true }, () => worker)

    worker.emit('exit', 0)
    await expect(pending).rejects.toThrow('exited 0 before replying')
  })

  // See postmortem/2026-12-25-daemon-killed-half-a-minute-after-its-first-start.md.
  // A worker made inside a worker thread keeps Node's list whatever it asks for.
  it.skipIf(!isMainThread)('ends its worker without closing a descriptor the worker had opened', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sweep-worker-'))
    const file = path.join(dir, 'worker.cjs')
    writeFileSync(file, LEAVES_A_DESCRIPTOR_OPEN)
    let fd = -1
    try {
      let ended: Promise<void> = Promise.resolve()
      const reply = await sweepStorageInWorker(file, {}, (workerFile) => {
        const worker = spawnStorageGcWorker(workerFile)
        ended = new Promise((resolve) => worker.once('exit', () => resolve()))
        return worker
      })
      fd = (reply as unknown as { fd: number }).fd
      await ended

      // Still the worker's file under that number: nobody closed it, nobody else took it.
      const [held, opened] = [fstatSync(fd), statSync(file)]
      expect([held.dev, held.ino]).toEqual([opened.dev, opened.ino])
    } finally {
      if (fd >= 0) closeSync(fd)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/** A stand-in worker file: opens itself, answers with the number, and ends with it open. */
const LEAVES_A_DESCRIPTOR_OPEN = `
const { parentPort } = require('node:worker_threads')
const { openSync } = require('node:fs')
parentPort.once('message', () => {
  parentPort.postMessage({ ok: true, value: { fd: openSync(__filename, 'r') } })
  parentPort.close()
})
`
