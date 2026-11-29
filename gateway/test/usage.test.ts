import { describe, expect, it } from 'vitest'
import { createUsageMeter, usageIn } from '../src/usage'
import { estimateReservation } from '../src/estimate'

describe('usage in an answer', () => {
  it('reads OpenAI chat, Responses and Anthropic usage', () => {
    expect(usageIn({ usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } })).toEqual({ input: 10, output: 3 })
    expect(usageIn({ response: { usage: { input_tokens: 7, output_tokens: 2 } } })).toEqual({ input: 7, output: 2 })
    expect(usageIn({ usage: { input_tokens: 5, output_tokens: 4, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 } })).toEqual({ input: 125, output: 4 })
    expect(usageIn({ message: { usage: { input_tokens: 9, output_tokens: 1 } } })).toEqual({ input: 9, output: 1 })
    expect(usageIn({ usage: null })).toBeNull()
    expect(usageIn({ choices: [] })).toBeNull()
  })

  it('meters a JSON answer whole', () => {
    const meter = createUsageMeter('application/json')
    const body = JSON.stringify({ id: 'x', usage: { prompt_tokens: 12, completion_tokens: 30 } })
    meter.write(Buffer.from(body.slice(0, 10)))
    meter.write(Buffer.from(body.slice(10)))
    expect(meter.tokens()).toEqual({ input: 12, output: 30 })
  })

  it('meters an Anthropic stream across its events, split at any byte', () => {
    const meter = createUsageMeter('text/event-stream')
    const stream = [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":0,"output_tokens":0}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"hi"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"input_tokens":32,"output_tokens":13}}\n\n'
    ].join('')
    for (let i = 0; i < stream.length; i += 7) meter.write(Buffer.from(stream.slice(i, i + 7)))
    expect(meter.tokens()).toEqual({ input: 32, output: 13 })
  })

  it('meters an OpenAI stream’s last chunk, and a Responses stream’s completed event', () => {
    const chat = createUsageMeter('text/event-stream')
    chat.write(Buffer.from('data: {"choices":[{"delta":{"content":"a"}}],"usage":null}\n\ndata: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":2}}\n\ndata: [DONE]\n\n'))
    expect(chat.tokens()).toEqual({ input: 8, output: 2 })
    const responses = createUsageMeter('text/event-stream; charset=utf-8')
    responses.write(Buffer.from('event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":6,"output_tokens":16}}}\n\n'))
    expect(responses.tokens()).toEqual({ input: 6, output: 16 })
  })

  it('has nothing to say of a stream without usage', () => {
    const meter = createUsageMeter('text/event-stream')
    meter.write(Buffer.from('data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: [DONE]\n\n'))
    expect(meter.tokens()).toBeNull()
  })
})

describe('the reservation', () => {
  const price = { input: 1, output: 4 }

  it('is the worst case: body bytes / 2 input tokens at the input price, plus the max output at the output price', () => {
    const body = { model: 'm', max_tokens: 100, messages: [] }
    const bytes = Buffer.byteLength(JSON.stringify(body))
    expect(estimateReservation('chat', body, bytes, price, 8192)).toEqual({ credits: Math.ceil(bytes / 2) + 400, body })
  })

  it('reads each route’s own max output field, and the largest when several are given', () => {
    expect(estimateReservation('chat', { max_completion_tokens: 10 }, 2, price, 8192).credits).toBe(1 + 40)
    expect(estimateReservation('chat', { max_tokens: 10, max_completion_tokens: 20 }, 2, price, 8192).credits).toBe(1 + 80)
    expect(estimateReservation('responses', { max_output_tokens: 5 }, 0, price, 8192).credits).toBe(1 + 20)
    expect(estimateReservation('messages', { max_tokens: 7 }, 4, price, 8192).credits).toBe(2 + 28)
  })

  it('forces a ceiling into a body that names no max output', () => {
    expect(estimateReservation('chat', { model: 'm' }, 10, price, 8192)).toEqual({ credits: 5 + 8192 * 4, body: { model: 'm', max_tokens: 8192 } })
    expect(estimateReservation('responses', {}, 10, price, 8192).body).toEqual({ max_output_tokens: 8192 })
    expect(estimateReservation('messages', {}, 10, price, 8192).body).toEqual({ max_tokens: 8192 })
  })
})
