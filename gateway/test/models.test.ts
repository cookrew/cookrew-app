import { describe, expect, it } from 'vitest'
import { anthropicModelList, offeredModel, openAiModelList } from '../src/models'

const OFFERED = ['DeepSeek-V4.1-Flash-HS']

describe('the allowlist', () => {
  it('takes an offered id bare, with the cookrew/ prefix, and in any case, and gives the upstream’s own name', () => {
    expect(offeredModel('DeepSeek-V4.1-Flash-HS', OFFERED)).toBe('DeepSeek-V4.1-Flash-HS')
    expect(offeredModel('cookrew/DeepSeek-V4.1-Flash-HS', OFFERED)).toBe('DeepSeek-V4.1-Flash-HS')
    expect(offeredModel('deepseek-v4.1-flash-hs', OFFERED)).toBe('DeepSeek-V4.1-Flash-HS')
  })

  it('refuses anything else', () => {
    for (const id of ['gpt-5', 'cookrew/gpt-5', 'other/DeepSeek-V4.1-Flash-HS', 'cookrew/', '', undefined, 42, null]) {
      expect(offeredModel(id, OFFERED)).toBeNull()
    }
  })
})

describe('the model lists', () => {
  it('answers only the offered models, in OpenAI’s list shape', () => {
    expect(openAiModelList(OFFERED, 1_800_000_000)).toEqual({
      object: 'list',
      data: [{ id: 'DeepSeek-V4.1-Flash-HS', object: 'model', created: 1_800_000_000, owned_by: 'cookrew' }]
    })
  })

  it('answers only the offered models, in Anthropic’s list shape', () => {
    expect(anthropicModelList(OFFERED, '2026-11-29T00:00:00Z')).toEqual({
      data: [{ type: 'model', id: 'DeepSeek-V4.1-Flash-HS', display_name: 'DeepSeek-V4.1-Flash-HS', created_at: '2026-11-29T00:00:00Z' }],
      has_more: false,
      first_id: 'DeepSeek-V4.1-Flash-HS',
      last_id: 'DeepSeek-V4.1-Flash-HS'
    })
  })
})
