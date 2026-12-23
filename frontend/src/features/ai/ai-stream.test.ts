import { describe, expect, it } from "vitest"

import { readSseMessages, toChatEvent } from "./ai-stream"

function streamOf(...chunks: string[]) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

async function collect(body: ReadableStream<Uint8Array>) {
  const messages = []
  for await (const message of readSseMessages(body)) messages.push(message)
  return messages
}

describe("readSseMessages", () => {
  it("parses complete events", async () => {
    const messages = await collect(
      streamOf('event: delta\ndata: {"text":"Hi"}\n\nevent: done\ndata: {}\n\n')
    )

    expect(messages).toEqual([
      { event: "delta", data: '{"text":"Hi"}' },
      { event: "done", data: "{}" },
    ])
  })

  it("reassembles events split across chunks, even mid-line", async () => {
    const messages = await collect(
      streamOf(
        "event: del",
        'ta\ndata: {"te',
        'xt":"a"}\n',
        "\nevent: done\n",
        "data: {}\n\n"
      )
    )

    expect(messages.map((message) => message.event)).toEqual(["delta", "done"])
    expect(messages[0].data).toBe('{"text":"a"}')
  })

  it("handles CRLF line endings, comments and multi-line data", async () => {
    const messages = await collect(
      streamOf(
        ": keep-alive\r\n\r\nevent: delta\r\ndata: one\r\ndata: two\r\n\r\n"
      )
    )

    expect(messages).toEqual([{ event: "delta", data: "one\ntwo" }])
  })

  it("decodes multi-byte characters split across chunks", async () => {
    const bytes = new TextEncoder().encode(
      'event: delta\ndata: {"text":"héllo €"}\n\n'
    )
    const cut = bytes.indexOf(0xc3) + 1
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut))
        controller.enqueue(bytes.slice(cut))
        controller.close()
      },
    })

    const messages = await collect(body)

    expect(JSON.parse(messages[0].data)).toEqual({ text: "héllo €" })
  })

  it("flushes a final event that lacks the blank-line terminator", async () => {
    const messages = await collect(streamOf('event: delta\ndata: {"text":"x"}'))

    expect(messages).toHaveLength(1)
  })

  it("cancels the underlying stream when the consumer stops early", async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode("event: delta\ndata: 1\n\n")
        )
      },
      cancel() {
        cancelled = true
      },
    })

    const messages = readSseMessages(body)
    await messages.next()
    await messages.return(undefined)

    expect(cancelled).toBe(true)
  })
})

describe("toChatEvent", () => {
  it("reads note sources and drops malformed ones", () => {
    expect(
      toChatEvent({
        event: "sources",
        data: '{"sources":[{"index":1,"noteId":"n","title":"T"},{"index":"2"}]}',
      })
    ).toEqual({
      type: "sources",
      sources: [{ index: 1, noteId: "n", title: "T" }],
    })
    expect(toChatEvent({ event: "sources", data: "{}" })).toBeNull()
  })

  it("maps known events", () => {
    expect(
      toChatEvent({ event: "conversation", data: '{"conversationId":"c1"}' })
    ).toEqual({ type: "conversation", conversationId: "c1" })
    expect(toChatEvent({ event: "delta", data: '{"text":"a"}' })).toEqual({
      type: "delta",
      text: "a",
    })
    expect(
      toChatEvent({
        event: "done",
        data: '{"conversationId":"c1","truncated":true,"usage":{"inputTokens":2,"outputTokens":3}}',
      })
    ).toEqual({
      type: "done",
      conversationId: "c1",
      truncated: true,
      usage: { inputTokens: 2, outputTokens: 3 },
    })
    expect(
      toChatEvent({
        event: "error",
        data: '{"statusCode":502,"message":"The AI provider request failed"}',
      })
    ).toEqual({
      type: "error",
      statusCode: 502,
      message: "The AI provider request failed",
    })
  })

  it("ignores unknown events and malformed payloads", () => {
    expect(toChatEvent({ event: "mystery", data: "{}" })).toBeNull()
    expect(toChatEvent({ event: "delta", data: "not json" })).toBeNull()
    expect(toChatEvent({ event: "delta", data: '{"text":1}' })).toBeNull()
    expect(toChatEvent({ event: "delta", data: "null" })).toBeNull()
  })
})
