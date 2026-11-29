import { creditsAsCny, type ModelUsage } from '../../../shared/cloud'
import { MODELS_WORDS, type CloudAnswer, type CloudModelsStatus } from '../../../shared/cloud-words'

/**
 * COOKREW CLOUD MODELS, AS THE ROW SAYS THEM (CloudModelsRow.tsx): what is
 * offered, today's use in money, and the one sentence that stands in the way
 * (everyone's allowance given out, this user's used up, or the gateway's own).
 */

export interface CloudModelsLines {
  readonly models: string | null
  readonly today: string | null
  readonly refusal: string | null
}

export function cloudModelsLines(status: CloudModelsStatus, usage: CloudAnswer<ModelUsage> | null): CloudModelsLines {
  const models = status.models.length > 0 ? MODELS_WORDS.models(status.models) : null
  if (usage === null) return { models, today: MODELS_WORDS.todayUnknown, refusal: null }
  if (!usage.ok) return { models, today: null, refusal: usage.why }
  const { usedCredit, dailyCredit, paused } = usage.value
  const today = MODELS_WORDS.today(creditsAsCny(usedCredit), creditsAsCny(dailyCredit))
  const refusal = paused ? MODELS_WORDS.paused : dailyCredit > 0 && usedCredit >= dailyCredit ? MODELS_WORDS.limit : null
  return { models, today, refusal }
}
