// THE DESKTOP HAS NO LEVELS (owner, 2026-10-31: "delete the levels code").
// The Levels view, the stage's devices and workspaces levels, the levels path
// in the header and the desktop's levels feed are gone, and so is the cookrew.dev
// shell they fed (owner, 2026-11-05). What stayed was renamed the same day: the
// zoom's Device stop draws this Mac's workspaces from /api/fleet and src/main/fleet.
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file: string): string => readFileSync(file, 'utf8')

describe('the shell is gone', () => {
  it('leaves no shell, embed or agent detail behind', () => {
    expect(existsSync('src/strata')).toBe(false)
    expect(existsSync('src/renderer/src/embed')).toBe(false)
    expect(existsSync('src/main/levels')).toBe(false)
    expect(existsSync('src/shared/levels.ts')).toBe(false)
    expect(existsSync('registry/src/strata-shell.ts')).toBe(false)
    expect(read('src/main/fleet/routes.ts')).not.toContain('/api/fleet/agents')
  })
})

describe('what the zoom view still reads', () => {
  it('keeps /api/fleet on the companion server', () => {
    const server = read('src/main/mobile-server.ts')
    expect(server).toContain("import { handleFleetRoutes } from './fleet/routes'")
    expect(server).toMatch(/handleFleetRoutes\(/)
  })
})
