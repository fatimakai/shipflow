import type { AiChatEvent, AiNoteSource } from "./ai-types"

export interface SseMessage {
  data: string
  event: string
}

/**
 * Incrementally decodes a text/event-stream body into messages. Handles events
 * split across network chunks and both LF and CRLF line endings.
 */
export async function* readSseMessages(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<SseMessage> {
  const reader = body.getReader()
  // Ends a pending read as soon as the caller aborts, whatever the transport.
  const cancel = () => void reader.cancel().catch(() => undefined)
  if (signal?.aborted) cancel()
  else signal?.addEventListener("abort", cancel, { once: true })
  const decoder = new TextDecoder()
  let buffer = ""

  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n")

      let boundary = buffer.indexOf("\n\n")
      while (boundary !== -1) {
        const message = parseBlock(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + 2)
        if (message) yield message
        boundary = buffer.indexOf("\n\n")
      }

      if (done) {
        const message = parseBlock(buffer)
        if (message) yield message
        return
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel)
    // Cancels the network request when the consumer stops early.
    await reader.cancel().catch(() => undefined)
  }
}

function parseBlock(block: string): SseMessage | null {
  let event = "message"
  const data: string[] = []

  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue
    const separator = line.indexOf(":")
    const field = separator === -1 ? line : line.slice(0, separator)
    const value =
      separator === -1 ? "" : line.slice(separator + 1).replace(/^ /, "")
    if (field === "event") event = value
    else if (field === "data") data.push(value)
  }

  return data.length === 0 ? null : { data: data.join("\n"), event }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isNoteSource(value: unknown): value is AiNoteSource {
  return (
    isRecord(value) &&
    typeof value.index === "number" &&
    typeof value.noteId === "string" &&
    typeof value.title === "string"
  )
}

/** Converts a raw SSE message into a typed chat event, or null if unknown. */
export function toChatEvent(message: SseMessage): AiChatEvent | null {
  let payload: unknown
  try {
    payload = JSON.parse(message.data)
  } catch {
    return null
  }
  if (!isRecord(payload)) return null

  switch (message.event) {
    case "conversation":
      return typeof payload.conversationId === "string"
        ? { type: "conversation", conversationId: payload.conversationId }
        : null
    case "sources":
      return Array.isArray(payload.sources)
        ? { type: "sources", sources: payload.sources.filter(isNoteSource) }
        : null
    case "delta":
      return typeof payload.text === "string"
        ? { type: "delta", text: payload.text }
        : null
    case "done":
      return typeof payload.conversationId === "string"
        ? {
            type: "done",
            conversationId: payload.conversationId,
            truncated: payload.truncated === true,
            usage: isRecord(payload.usage)
              ? {
                  inputTokens: Number(payload.usage.inputTokens) || 0,
                  outputTokens: Number(payload.usage.outputTokens) || 0,
                }
              : null,
          }
        : null
    case "error":
      return {
        type: "error",
        message:
          typeof payload.message === "string"
            ? payload.message
            : "The assistant failed to respond",
        statusCode:
          typeof payload.statusCode === "number" ? payload.statusCode : 500,
      }
    default:
      return null
  }
}
