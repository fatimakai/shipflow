import { apiClient, apiPostStream } from "@/api/api-client"
import { ApiError } from "@/api/api-error"

import { readSseMessages, toChatEvent } from "./ai-stream"
import type { AiActivitySummary, AiChatEvent } from "./ai-types"

function aiPath(organizationId: string) {
  return `/organizations/${encodeURIComponent(organizationId)}/ai`
}

export const aiApi = {
  async *streamChat(
    organizationId: string,
    body: { conversationId?: string; message: string },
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

    for await (const message of readSseMessages(response.body)) {
      const event = toChatEvent(message)
      if (event) yield event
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
