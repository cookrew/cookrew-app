/** One asset as the registry's bundle carries it. */
export interface BundledSource {
  name: string
  type: string
  /** A text asset as it is served; a binary one in base64. */
  body: string
  encoding?: 'base64'
}
/** A script or a module without its comments and blank lines; any other file as it is. */
export function shipped(source: string, file: string): string
export function bundledAssets(): BundledSource[]
