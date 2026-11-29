import { createHash, randomBytes } from 'node:crypto'

/**
 * The folder name a shared workspace gets in the sandbox: its name made safe,
 * and six hex of its id, so two workspaces of one name never share a folder.
 * Matches SHARE_SLUG_PATTERN (shared/sandbox-share.ts).
 */
export function shareSlug(name: string, workspaceId: string): string {
  const words = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '')
  const tag = createHash('sha256').update(workspaceId).digest('hex').slice(0, 6)
  return `${words || 'workspace'}-${tag}`
}

/** A share's id: 16 random bytes, base64url (SHARE_ID_PATTERN). */
export const mintShareId = (): string => randomBytes(16).toString('base64url')
