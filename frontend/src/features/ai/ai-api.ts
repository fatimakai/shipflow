import { apiClient, apiPostStream } from "@/api/api-client"
import { ApiError } from "@/api/api-error"

import { readSseMessages, toChatEvent } from "./ai-stream"
import type { AiActivitySummary, AiChatEvent, AiStatus } from "./ai-types"

function aiPath(organizationId: string) {
  return `/organizations/${encodeURIComponent(organizationId)}/ai`
}

export const aiApi = {
  getStatus: (organizationId: string) =>
    apiClient.get<AiStatus>(`${aiPath(organizationId)}/status`, { auth: true }),

  async *streamChat(
    organizationId: string,
    body: { conversationId?: string; message: string; useNotes?: boolean },
    signal: AbortSignal
  ): AsyncGenerator<AiChatEvent> {
    const response = await apiPostStream(`${aiPath(organizationId)}/chat`, {
      json: body,
      signal,
    })

    if (!response.body) {
      throw new ApiError("The assistant returned an empty response", {
        statusCode: response.status,
      })
    }

    for await (const message of readSseMessages(response.body, signal)) {
      const event = toChatEvent(message)
      if (event) yield event
    }

    if (signal.aborted) {
      throw new DOMException("The request was aborted", "AbortError")
    }
  },

  summariseActivity: (organizationId: string, days?: number) =>
    apiClient.post<AiActivitySummary>(
      `${aiPath(organizationId)}/activity-summary`,
      {
        auth: true,
        json: days === undefined ? {} : { days },
      }
    ),
}
