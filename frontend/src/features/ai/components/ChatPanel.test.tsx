import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { http, HttpResponse } from "msw"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"

import { server } from "@/test/mocks/server"

import { ChatPanel } from "./ChatPanel"

const chatUrl = "http://localhost:3000/api/v1/organizations/org-1/ai/chat"

const sse = (...events: Array<[string, unknown]>) =>
  events
    .map(
      ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    )
    .join("")

/** Answers every chat request with `answer` and records the request bodies. */
function chatReturns(answer: string, sources?: unknown[]) {
  const bodies: unknown[] = []
  server.use(
    http.post(chatUrl, async ({ request }) => {
      bodies.push(await request.json())
      return new HttpResponse(
        sse(
          ["conversation", { conversationId: "c1" }],
          ...(sources ? [["sources", { sources }] as [string, unknown]] : []),
          ["delta", { text: answer }],
          ["done", { conversationId: "c1", truncated: false, usage: null }]
        ),
        { headers: { "content-type": "text/event-stream" } }
      )
    })
  )
  return bodies
}

function renderPanel(notesSearch: boolean) {
  render(
    <MemoryRouter>
      <ChatPanel
        maxLength={4000}
        notesSearch={notesSearch}
        organizationId="org-1"
      />
    </MemoryRouter>
  )
}

async function ask(question: string) {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText("Message the assistant"), question)
  await user.click(screen.getByRole("button", { name: "Send" }))
}

describe("ChatPanel", () => {
  it("offers no notes switch where notes are not searchable", async () => {
    const bodies = chatReturns("Hello.")
    renderPanel(false)

    expect(screen.queryByRole("switch")).not.toBeInTheDocument()
    await ask("Hi")

    expect(await screen.findByText("Hello.")).toBeInTheDocument()
    expect(bodies).toEqual([{ message: "Hi" }])
  })

  it("asks from notes and links citations to the notes", async () => {
    const bodies = chatReturns("Tuesdays [1].", [
      { index: 1, noteId: "note-a", title: "Release day" },
    ])
    renderPanel(true)

    await userEvent.click(
      screen.getByRole("switch", { name: "Answer from my notes" })
    )
    await ask("When do we deploy?")

    expect(
      await screen.findByRole("link", { name: "Source 1: Release day" })
    ).toHaveAttribute("href", "/notes/note-a")
    expect(screen.getByRole("link", { name: "Release day" })).toHaveAttribute(
      "href",
      "/notes/note-a"
    )
    expect(screen.getByText("Sources")).toBeInTheDocument()
    expect(bodies).toEqual([{ message: "When do we deploy?", useNotes: true }])
  })

  it("leaves a number without a source as plain text", async () => {
    chatReturns("See [2].", [
      { index: 1, noteId: "note-a", title: "Release day" },
    ])
    renderPanel(true)

    await userEvent.click(screen.getByRole("switch"))
    await ask("Where?")

    expect(await screen.findByText("Notes searched")).toBeInTheDocument()
    expect(
      screen.queryByRole("link", { name: /Source 2/ })
    ).not.toBeInTheDocument()
  })
})
