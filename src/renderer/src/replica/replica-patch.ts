/**
 * PUTTING A PICTURE INTO THE COPY ONCE IT ARRIVES (replica-placeholder.ts drew
 * it without one).
 *
 * Two kinds of place name a ref in the drawn copy:
 *   - an attribute of a node, found by its recorded id in rrweb's mirror and
 *     set to the value the applier worked out (a node that is gone is skipped);
 *   - a stylesheet rule whose text names it (a <style>, an inlined sheet, a
 *     rule a batch inserted): the rule is put back at the same index with the
 *     blob: URL in its text, inserted before the old one is deleted, so a rule
 *     the sheet will not take back is never lost and every later rule keeps
 *     its index for rrweb's own changes.
 *
 * One pass over the sheets for every ref that arrived together; at most
 * REPLICA_PATCH_RULES_MAX rules read. Nothing here throws: a copy that cannot be
 * patched keeps its placeholders.
 */
import type { ReplicaMirror } from './replica-node'

/** What one pass puts in. */
export interface ReplicaPatch {
  readonly attributes: readonly { readonly id: number; readonly name: string; readonly value: string }[]
  /** ref -> blob: URL, for the stylesheet rules that name it. */
  readonly css: ReadonlyMap<string, string>
}

export const REPLICA_PATCH_RULES_MAX = 20_000

const ELEMENT = 1
const REF_TEXT = /cookrewref:([0-9a-f]{8})/g

interface RuleList {
  readonly length: number
  readonly [index: number]: { readonly cssText: string } | undefined
}

interface SheetLike {
  readonly cssRules: RuleList
  insertRule(rule: string, index: number): number
  deleteRule(index: number): void
}

interface Settable {
  readonly nodeType: number
  readonly isConnected?: boolean
  setAttribute(name: string, value: string): void
}

const isSettable = (node: unknown): node is Settable =>
  typeof node === 'object' && node !== null && (node as Settable).nodeType === ELEMENT && typeof (node as Settable).setAttribute === 'function'

function patchAttributes(mirror: ReplicaMirror, attributes: ReplicaPatch['attributes']): number {
  let done = 0
  for (const { id, name, value } of attributes) {
    const node = mirror.getNode?.(id)
    if (!isSettable(node) || node.isConnected === false) continue
    try {
      node.setAttribute(name, value)
      done += 1
    } catch {
      // A name the element will not take: its placeholder stays.
    }
  }
  return done
}

const rulesOf = (sheet: SheetLike): RuleList | null => {
  try {
    return sheet.cssRules
  } catch {
    return null
  }
}

/** Rewrite the rules of one sheet; how many rules were read and rewritten. */
function patchSheet(sheet: SheetLike, css: ReadonlyMap<string, string>, budget: number): { read: number; done: number } {
  if (rulesOf(sheet) === null) return { read: 0, done: 0 }
  let read = 0
  let done = 0
  // Read the list afresh each time: a rule put back is a new entry in it.
  for (let at = 0; at < (rulesOf(sheet)?.length ?? 0) && read < budget; at += 1) {
    read += 1
    const text = rulesOf(sheet)?.[at]?.cssText ?? ''
    if (!text.includes('cookrewref:')) continue
    const next = text.replace(REF_TEXT, (whole, ref: string) => css.get(ref) ?? whole)
    if (next === text) continue
    try {
      sheet.insertRule(next, at)
      sheet.deleteRule(at + 1)
      done += 1
    } catch {
      // The sheet would not take the rewritten rule: the old one is still there.
    }
  }
  return { read, done }
}

function patchRules(doc: Document, css: ReadonlyMap<string, string>): number {
  const sheets = [...Array.from((doc.styleSheets ?? []) as ArrayLike<unknown>), ...((doc as { adoptedStyleSheets?: unknown[] }).adoptedStyleSheets ?? [])]
  let budget = REPLICA_PATCH_RULES_MAX
  let done = 0
  for (const sheet of sheets) {
    if (budget <= 0) break
    const pass = patchSheet(sheet as SheetLike, css, budget)
    budget -= pass.read
    done += pass.done
  }
  return done
}

/** Put what arrived into the copy on screen; how many attributes and rules were patched. */
export function patchCopy(doc: Document | null, mirror: ReplicaMirror, patch: ReplicaPatch): { attributes: number; rules: number } {
  if (doc === null) return { attributes: 0, rules: 0 }
  const attributes = patchAttributes(mirror, patch.attributes)
  const rules = patch.css.size > 0 ? patchRules(doc, patch.css) : 0
  return { attributes, rules }
}
