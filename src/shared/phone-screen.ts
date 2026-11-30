export interface PhoneViewport {
  readonly width: number
  readonly height: number
  readonly dpr: number
}

/** A client requests a shape, not display coordinates or a capture address. */
export function parsePhoneViewport(value: unknown): PhoneViewport | null {
  if (!value || typeof value !== 'object') return null
  const { width, height, dpr } = value as Partial<PhoneViewport>
  if (typeof width !== 'number' || !Number.isFinite(width) || width < 200 || width > 4096 ||
      typeof height !== 'number' || !Number.isFinite(height) || height < 200 || height > 4096 ||
      typeof dpr !== 'number' || !Number.isFinite(dpr) || dpr < 1 || dpr > 4) return null
  if (Math.max(width, height) / Math.min(width, height) > 4) return null
  return { width, height, dpr }
}
