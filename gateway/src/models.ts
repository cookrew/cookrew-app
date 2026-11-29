import { MODELS_PROVIDER_ID } from '../../src/shared/cloud'

/**
 * THE ALLOWLIST. A device's Magpie knows these models as `cookrew/<model>`;
 * a client may send either that or the upstream's own name, in any case. What
 * goes upstream is always the upstream's own spelling, from the list.
 */

export const MODEL_PREFIX = `${MODELS_PROVIDER_ID}/`

/** The upstream id to forward, or null when the id names no offered model. */
export function offeredModel(id: unknown, offered: readonly string[]): string | null {
  if (typeof id !== 'string' || id.length > 256) return null
  const bare = id.toLowerCase().startsWith(MODEL_PREFIX) ? id.slice(MODEL_PREFIX.length) : id
  if (bare === '') return null
  return offered.find((model) => model.toLowerCase() === bare.toLowerCase()) ?? null
}

export const openAiModel = (id: string, created: number) => ({ id, object: 'model', created, owned_by: MODELS_PROVIDER_ID })

export const openAiModelList = (offered: readonly string[], created: number) => ({
  object: 'list',
  data: offered.map((id) => openAiModel(id, created))
})

export const anthropicModel = (id: string, createdAt: string) => ({ type: 'model', id, display_name: id, created_at: createdAt })

export const anthropicModelList = (offered: readonly string[], createdAt: string) => ({
  data: offered.map((id) => anthropicModel(id, createdAt)),
  has_more: false,
  first_id: offered[0] ?? null,
  last_id: offered[offered.length - 1] ?? null
})
