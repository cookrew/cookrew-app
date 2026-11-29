import type { ServerResponse } from 'node:http'
import { refusal, type RefusalCode, type Surface } from './refusal'

/** A JSON answer, unless the response is already under way or gone. */
export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent || res.destroyed) return
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)), ...headers })
  res.end(text)
}

/** A refusal shaped for the surface; returns its status for the log. */
export function sendRefusal(res: ServerResponse, surface: Surface, code: RefusalCode, extra: { message?: string; headers?: Record<string, string> } = {}): number {
  const answer = refusal(surface, code, extra.message)
  sendJson(res, answer.status, answer.body, extra.headers)
  return answer.status
}
