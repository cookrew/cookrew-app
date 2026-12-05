export function cacheSettled(jobs: ReadonlyArray<{
  name: string
  status: string
  conclusion?: string | null
  steps?: ReadonlyArray<{ name: string; status: string }>
}>): boolean
