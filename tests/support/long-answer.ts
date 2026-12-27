/** An answer that states no length and is `size` bytes long, how much of it was taken, and whether it was let go. */
export function longAnswer(size: number, status = 200, start = ''): { readonly response: Response; readonly seen: { taken: number; letGo: boolean } } {
  const seen = { taken: 0, letGo: false }
  const piece = new Uint8Array(16 * 1024).fill(0x20)
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (seen.taken >= size) return controller.close()
        const next = seen.taken === 0 && start !== '' ? new TextEncoder().encode(start) : piece
        seen.taken += next.length
        controller.enqueue(next)
      },
      cancel: () => void (seen.letGo = true)
    },
    { highWaterMark: 0 }
  )
  return { response: new Response(body, { status, headers: { 'content-type': 'application/json' } }), seen }
}
