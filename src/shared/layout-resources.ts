/**
 * THE BYTES A LAYOUT LIST MAY NAME, BY WHAT THEY ARE: pictures and fonts the card page itself loaded
 * (main/layout/page-fetch.ts). Never a page, a script or data: nothing a phone could open as a document.
 */

/** One resource's bytes at most; a larger one is a gap (the picture shows it). */
export const LAYOUT_RESOURCE_MAX = 4 * 1024 * 1024

const SERVABLE = /^(image\/[\w.+-]+|font\/[\w.+-]+|text\/css|application\/(octet-stream|font-[\w.+-]+|x-font-[\w.+-]+|vnd\.ms-fontobject))$/

/** The type a resource travels and is drawn as, or null when it must not travel at all. */
export function servableType(contentType: string | null | undefined): string | null {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (type === '') return 'application/octet-stream'
  return SERVABLE.test(type) ? type : null
}
