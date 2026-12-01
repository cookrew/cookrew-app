import { createHash } from 'node:crypto'
import type { ReplicaTile } from '../../shared/replica-wire'

/**
 * WHAT A PHONE ALREADY HAS OF ONE NODE (QA 2026-12-01): a tile is the same
 * picture as another when its image size (the box's size at its density) and
 * its JPEG bytes are. Where the box sits does not matter: the phone paints the
 * picture inside the copied element's own box (renderer replica-tiles.ts).
 *
 * The bytes are hashed, not kept: the pump and every viewer remember one key
 * per node instead of up to REPLICA_TILE_MAX characters. One tile object is
 * hashed once however many viewers hear it.
 */

const keys = new WeakMap<ReplicaTile, string>()

export function tileKey(tile: ReplicaTile): string {
  const known = keys.get(tile)
  if (known !== undefined) return known
  const key = `${tile.w}x${tile.h}:${createHash('sha1').update(tile.data).digest('base64')}`
  keys.set(tile, key)
  return key
}
