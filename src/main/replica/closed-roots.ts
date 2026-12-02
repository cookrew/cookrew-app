/**
 * CLOSED SHADOW ROOTS, SEEN FROM OUTSIDE THE PAGE (review 2026-12-02).
 *
 * Nothing that runs in the page can look into a closed shadow root: not the
 * recorder in its isolated world, not rrweb, not a patch of attachShadow (a
 * declarative `<template shadowrootmode="closed">` never calls it, and a page
 * can keep the original). A field inside one, echoed into the page's own text,
 * cannot be judged, so a document with a closed shadow root is not copied at
 * all, and only CDP can tell: it lists every shadow root with its type. How
 * each batch is judged is closed-root-guard.ts; this reads one CDP node tree.
 *
 * Walked with a stack of its own: a page's DOM is as deep as the page likes.
 */

interface DomNode {
  readonly shadowRootType?: unknown
  readonly shadowRoots?: readonly DomNode[]
  readonly children?: readonly DomNode[]
  readonly contentDocument?: DomNode
}

/** Does this CDP node (or anything under it, frames' documents included) hold a closed shadow root? */
export function holdsClosedRoot(root: unknown): boolean {
  const stack: unknown[] = [root]
  while (stack.length > 0) {
    const node = stack.pop() as DomNode | null | undefined
    if (typeof node !== 'object' || node === null) continue
    if (node.shadowRootType === 'closed') return true
    for (const shadow of node.shadowRoots ?? []) stack.push(shadow)
    for (const child of node.children ?? []) stack.push(child)
    if (node.contentDocument) stack.push(node.contentDocument)
  }
  return false
}
