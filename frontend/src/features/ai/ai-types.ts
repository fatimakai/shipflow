// Hand-written because the generated OpenAPI client does not describe the
// streaming chat endpoint. The summary shapes mirror the backend DTOs.

export interface AiTokenUsage {
  inputTokens: number
  outputTokens: number
}

/** A note an answer may cite as [index]. */
export interface AiNoteSource {
  index: number
  noteId: string
  title: string
}

export type AiChatEvent =
  | { type: "conversation"; conversationId: string }
  | { type: "sources"; sources: AiNoteSource[] }
  | { type: "delta"; text: string }
  | {
      type: "done"
      conversationId: string
      truncated: boolean
      usage: AiTokenUsage | null
    }
  | { type: "error"; message: string; statusCode: number }

export interface AiStatus {
  enabled: boolean
}

export interface AiActivitySummary {
  aiGenerated: boolean
  eventCount: number
  generatedAt: string
  headline: string
  highlights: string[]
  periodDays: number
  risks: string[]
}
