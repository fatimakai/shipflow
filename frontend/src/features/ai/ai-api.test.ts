import { http, HttpResponse } from "msw"
import { afterEach, describe, expect, it, vi } from "vitest"

import { configureApiAuth } from "@/api/api-client"
import { server } from "@/test/mocks/server"

import { aiApi } from "./ai-api"
import type { AiChatEvent } from "./ai-types"

const chatUrl = "http://localhost:3000/api/v1/organizations/org-1/ai/chat"

function sse(...frames: Array<[string, unknown]>) {
  const encoder = new TextEncoder()
  return new HttpResponse(
    new ReadableStream({
      start(controller) {
        for (const [event, data] of frames) {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          )
        }
        controller.close()
      },
    }),
    { headers: { "content-type": "text/event-stream" } }
  )
}

async function collect(events: AsyncGenerator<AiChatEvent>) {
  const collected: AiChatEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

afterEach(() => {
  configureApiAuth({
    clearSession: () => undefined,
    getAccessToken: () => null,
  })
})

describe("aiApi.streamChat", () => {
  it("sends the bearer token and yields typed events", async () => {
    configureApiAuth({
      clearSession: () => undefined,
      getAccessToken: () => "token-1",
    })
    let authorization: string | null = null
    let body: unknown
    server.use(
      http.post(chatUrl, async ({ request }) => {
        authorization = request.headers.get("authorization")
        body = await request.json()
        return sse(
          ["conversation", { conversationId: "c1" }],
          ["delta", { text: "Hello" }],
          ["done", { conversationId: "c1", truncated: false, usage: null }]
        )
      })
    )

    const events = await collect(
      aiApi.streamChat("org-1", { message: "Hi" }, new AbortController().signal)
    )

    expect(authorization).toBe("Bearer token-1")
    expect(body).toEqual({ message: "Hi" })
    expect(events.map((event) => event.type)).toEqual([
      "conversation",
      "delta",
      "done",
    ])
  })

  it("refreshes an expired token once and retries", async () => {
    let currentToken = "expired"
    const refresh = vi.fn(async () => {
      currentToken = "fresh"
      return currentToken
    })
    configureApiAuth({
      clearSession: () => undefined,
      getAccessToken: () => currentToken,
      refreshAccessToken: refresh,
    })
    const seen: Array<string | null> = []
    server.use(
      http.post(chatUrl, ({ request }) => {
        seen.push(request.headers.get("authorization"))
        return request.headers.get("authorization") === "Bearer fresh"
          ? sse(["delta", { text: "ok" }])
          : HttpResponse.json(
              { statusCode: 401, message: "no" },
              { status: 401 }
            )
      })
    )

    const events = await collect(
      aiApi.streamChat("org-1", { message: "Hi" }, new AbortController().signal)
    )

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(["Bearer expired", "Bearer fresh"])
    expect(events).toEqual([{ type: "delta", text: "ok" }])
  })

  it.each([
    [403, "Required organization capability is missing"],
    [429, "This organization has used its daily AI token budget"],
    [503, "The AI assistant is not configured for this deployment"],
  ])("raises the backend error for status %s", async (status, message) => {
    server.use(
      http.post(chatUrl, () =>
        HttpResponse.json({ statusCode: status, message }, { status })
      )
    )

    await expect(
      collect(
        aiApi.streamChat(
          "org-1",
          { message: "Hi" },
          new AbortController().signal
        )
      )
    ).rejects.toMatchObject({ statusCode: status, message })
  })

  it("stops with an abort error when the caller cancels", async () => {
    const controller = new AbortController()
    server.use(
      http.post(chatUrl, () => {
        // Never completes: the caller has to cancel.
        return new HttpResponse(new ReadableStream({ start() {} }), {
          headers: { "content-type": "text/event-stream" },
        })
      })
    )

    const pending = collect(
      aiApi.streamChat("org-1", { message: "Hi" }, controller.signal)
    )
    setTimeout(() => controller.abort(), 20)

    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  })
})

describe("aiApi.summariseActivity", () => {
  it("posts the period and returns the summary", async () => {
    let body: unknown
    server.use(
      http.post(
        "http://localhost:3000/api/v1/organizations/org-1/ai/activity-summary",
        async ({ request }) => {
          body = await request.json()
          return HttpResponse.json({
            headline: "Quiet",
            highlights: [],
            risks: [],
            periodDays: 3,
            eventCount: 0,
            aiGenerated: false,
            generatedAt: "2026-12-13T00:00:00.000Z",
          })
        }
      )
    )

    const summary = await aiApi.summariseActivity("org-1", 3)

    expect(body).toEqual({ days: 3 })
    expect(summary.headline).toBe("Quiet")
  })
})
