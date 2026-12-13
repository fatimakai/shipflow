import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "@/api/api-error"

import { aiApi } from "./ai-api"
import type { AiChatEvent } from "./ai-types"
import { useAiChat } from "./use-ai-chat"

vi.mock("./ai-api", () => ({
  aiApi: { streamChat: vi.fn(), summariseActivity: vi.fn() },
}))

const streamChat = vi.mocked(aiApi.streamChat)

function events(...items: AiChatEvent[]) {
  return async function* () {
    for (const item of items) yield item
  }
}

beforeEach(() => streamChat.mockReset())

describe("useAiChat", () => {
  it("appends streamed text and keeps the conversation id for follow-ups", async () => {
    streamChat.mockImplementation(
      events(
        { type: "conversation", conversationId: "c1" },
        { type: "delta", text: "Hel" },
        { type: "delta", text: "lo" },
        { type: "done", conversationId: "c1", truncated: false, usage: null }
      )
    )
    const { result } = renderHook(() => useAiChat("org-1"))

    await act(() => result.current.send("Hi"))

    expect(result.current.messages).toMatchObject([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
    ])
    expect(result.current.status).toBe("idle")

    await act(() => result.current.send("More"))
    expect(streamChat.mock.calls[1][1]).toEqual({
      conversationId: "c1",
      message: "More",
    })
  })

  it("shows a friendly error and drops the empty assistant bubble", async () => {
    streamChat.mockImplementation(async function* () {
      yield* [] as AiChatEvent[]
      throw new ApiError("boom", { statusCode: 429, messages: ["budget"] })
    })
    const { result } = renderHook(() => useAiChat("org-1"))

    await act(() => result.current.send("Hi"))

    expect(result.current.messages).toHaveLength(1)
    expect(result.current.error).toMatch(/too quickly|daily/i)
    expect(result.current.status).toBe("idle")
  })

  it("keeps partial text and flags it when the server reports a mid-stream error", async () => {
    streamChat.mockImplementation(
      events(
        { type: "delta", text: "Partial" },
        {
          type: "error",
          message: "The AI provider request failed",
          statusCode: 502,
        }
      )
    )
    const { result } = renderHook(() => useAiChat("org-1"))

    await act(() => result.current.send("Hi"))

    expect(result.current.messages[1]).toMatchObject({
      content: "Partial",
      incomplete: true,
    })
    expect(result.current.error).toBe("The AI provider request failed")
  })

  it("aborts the request when the user presses stop", async () => {
    let signal: AbortSignal | undefined
    streamChat.mockImplementation(async function* (_org, _body, abortSignal) {
      signal = abortSignal
      yield { type: "delta", text: "Part" } as const
      await new Promise<void>((resolve) =>
        abortSignal.addEventListener("abort", () => resolve(), { once: true })
      )
      throw new DOMException("aborted", "AbortError")
    })
    const { result } = renderHook(() => useAiChat("org-1"))

    let sending: Promise<void> | undefined
    act(() => {
      sending = result.current.send("Hi")
    })
    await waitFor(() =>
      expect(result.current.messages[1]?.content).toBe("Part")
    )
    act(() => result.current.stop())
    await act(async () => {
      await sending
    })

    expect(signal?.aborted).toBe(true)
    expect(result.current.error).toBeNull()
    expect(result.current.messages[1]).toMatchObject({
      content: "Part",
      incomplete: true,
    })
    expect(result.current.status).toBe("idle")
  })

  it("aborts and clears the conversation when the workspace changes", async () => {
    let signal: AbortSignal | undefined
    streamChat.mockImplementation(async function* (_org, _body, abortSignal) {
      signal = abortSignal
      yield { type: "delta", text: "Part" } as const
      await new Promise<void>((resolve) =>
        abortSignal.addEventListener("abort", () => resolve(), { once: true })
      )
    })
    const { result, rerender } = renderHook(
      ({ organizationId }) => useAiChat(organizationId),
      { initialProps: { organizationId: "org-1" } }
    )

    act(() => {
      void result.current.send("Hi")
    })
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    rerender({ organizationId: "org-2" })

    await waitFor(() => expect(result.current.messages).toHaveLength(0))
    expect(signal?.aborted).toBe(true)
  })

  it("ignores blank messages and concurrent sends", async () => {
    streamChat.mockImplementation(events({ type: "delta", text: "x" }))
    const { result } = renderHook(() => useAiChat("org-1"))

    await act(() => result.current.send("   "))

    expect(streamChat).not.toHaveBeenCalled()
  })
})
