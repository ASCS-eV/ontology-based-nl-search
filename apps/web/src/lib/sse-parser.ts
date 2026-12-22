/**
 * SSE stream helpers for the web client, built on `@ontology-search/core/sse/parser`.
 */
import { type ParsedSSEEvent, parseSSEBuffer } from '@ontology-search/core/sse/parser'

export {
  collectSSEEvents,
  type ParsedSSEEvent,
  parseSSEBuffer,
  type SSEParseResult,
} from '@ontology-search/core/sse/parser'

/**
 * Read a streaming `text/event-stream` HTTP response chunk by chunk and invoke
 * `onEvent` for each parsed SSE event.
 */
export async function consumeSSEStream(
  res: Response,
  onEvent: (event: ParsedSSEEvent) => void
): Promise<void> {
  const reader = res.body?.getReader()
  if (!reader) throw new Error('No response stream')

  const decoder = new TextDecoder()
  let buffer = ''
  let pendingEvent = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    const result = parseSSEBuffer(buffer, pendingEvent)
    buffer = result.remainder
    pendingEvent = result.pendingEvent

    for (const parsed of result.events) {
      onEvent(parsed)
    }
  }
}
