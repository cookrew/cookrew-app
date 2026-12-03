export function cacheSettled(jobs: ReadonlyArray<{
  name: string
  status: string
  steps?: ReadonlyArray<{ name: string; status: string }>
}>): boolean
