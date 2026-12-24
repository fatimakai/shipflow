import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { http, HttpResponse } from "msw"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, describe, expect, it } from "vitest"

import type {
  NoteResponseDto,
  OrganizationListResponseDto,
} from "@/api/generated"
import { createQueryClient } from "@/api/query-client"
import { NotesRoute } from "@/features/notes/components/NotesRoute"
import { roleCapabilities } from "@/features/organizations/organization-capabilities"
import { organizationKeys } from "@/features/organizations/organization-queries"
import { useOrganizationStore } from "@/stores/organization.store"
import { server } from "@/test/mocks/server"

import { NoteDetail } from "./NoteDetail"
import { Notes } from "./Notes"

const organizationId = "11111111-1111-4111-8111-111111111111"
const notesUrl = `http://localhost:3000/api/v1/organizations/${organizationId}/notes`

const note: NoteResponseDto = {
  author: { displayName: "Alex Morgan", id: "user-1" },
  body: "We deploy on Tuesdays. <img src=x onerror=alert(1)>",
  canEdit: true,
  createdAt: "2026-12-01T10:00:00.000Z",
  excerpt: "We deploy on Tuesdays.",
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  indexStatus: "indexed",
  title: "Release day",
  updatedAt: "2026-12-02T10:00:00.000Z",
}

function handlers({ indexingEnabled = true, canEdit = true } = {}) {
  server.use(
    http.get(`${notesUrl}/status`, () =>
      HttpResponse.json({
        indexingEnabled,
        maxNotes: 200,
        maxTotalBodyChars: 1000000,
        noteCount: 1,
        totalBodyChars: 22,
      })
    ),
    http.get(notesUrl, () =>
      HttpResponse.json({
        items: [{ ...note, canEdit }],
        pagination: { limit: 20, page: 1, total: 1, totalPages: 1 },
      })
    ),
    http.get(`${notesUrl}/${note.id}`, () =>
      HttpResponse.json({ ...note, canEdit })
    )
  )
}

function renderAt(
  path: string,
  role: "MEMBER" | "VIEWER" = "MEMBER",
  capabilities = [...roleCapabilities[role]]
) {
  const queryClient = createQueryClient()
  queryClient.setQueryData<OrganizationListResponseDto>(organizationKeys.list, {
    items: [
      {
        createdAt: "2026-08-01T00:00:00.000Z",
        currentUserCapabilities: capabilities,
        currentUserRole: role,
        id: organizationId,
        memberCount: 2,
        membershipId: "22222222-2222-4222-8222-222222222222",
        name: "Northstar Labs",
        owner: {
          avatarUrl: null,
          displayName: "Alex Morgan",
          email: "alex@example.com",
          id: "user-1",
        },
        ownerId: "user-1",
        slug: "northstar-labs",
        updatedAt: "2026-08-01T00:00:00.000Z",
      },
    ],
    pagination: { limit: 100, page: 1, total: 1, totalPages: 1 },
  })
  useOrganizationStore.getState().setActiveOrganization(organizationId)

  render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={queryClient}>
        <Routes>
          <Route element={<NotesRoute />}>
            <Route path="/notes" element={<Notes />} />
            <Route path="/notes/:noteId" element={<NoteDetail />} />
          </Route>
          <Route path="/dashboard" element={<p>Dashboard page</p>} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

afterEach(() => useOrganizationStore.getState().clearActiveOrganization())

describe("Notes", () => {
  it("lists notes, links to each and warns that they reach the provider", async () => {
    handlers()
    renderAt("/notes")

    expect(
      await screen.findByRole("link", { name: "Release day" })
    ).toHaveAttribute("href", `/notes/${note.id}`)
    expect(screen.getByText("Searchable")).toBeInTheDocument()
    expect(screen.getByText(/sent to the configured AI/)).toBeInTheDocument()
  })

  it("creates a note", async () => {
    handlers()
    let sent: unknown
    server.use(
      http.post(notesUrl, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json(note, { status: 201 })
      })
    )
    const user = userEvent.setup()
    renderAt("/notes")

    await user.click(await screen.findByRole("button", { name: "New note" }))
    await user.type(screen.getByLabelText("Title"), "Release day")
    await user.type(screen.getByLabelText("Note"), "We deploy on Tuesdays.")
    await user.click(screen.getByRole("button", { name: "Save note" }))

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    )
    expect(sent).toEqual({
      body: "We deploy on Tuesdays.",
      title: "Release day",
    })
  })

  it("shows the server's message when a limit is reached", async () => {
    handlers()
    server.use(
      http.post(notesUrl, () =>
        HttpResponse.json(
          { message: "This workspace has reached its limit of 200 notes" },
          { status: 409 }
        )
      )
    )
    const user = userEvent.setup()
    renderAt("/notes")

    await user.click(await screen.findByRole("button", { name: "New note" }))
    await user.type(screen.getByLabelText("Title"), "One too many")
    await user.type(screen.getByLabelText("Note"), "Body")
    await user.click(screen.getByRole("button", { name: "Save note" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "limit of 200 notes"
    )
  })

  it("is read-only for a viewer and hides indexing when it is off", async () => {
    handlers({ canEdit: false, indexingEnabled: false })
    renderAt("/notes", "VIEWER")

    await screen.findByRole("link", { name: "Release day" })
    expect(
      screen.queryByRole("button", { name: "New note" })
    ).not.toBeInTheDocument()
    expect(screen.queryByText("Searchable")).not.toBeInTheDocument()
    expect(
      screen.queryByText(/sent to the configured AI/)
    ).not.toBeInTheDocument()
  })

  it("shows a note as plain text, without markup from its body", async () => {
    handlers()
    renderAt(`/notes/${note.id}`)

    expect(await screen.findByText(note.body)).toBeInTheDocument()
    expect(document.querySelector("img")).toBeNull()
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Index again" })
    ).toBeInTheDocument()
  })

  it("leaves for the dashboard where the backend has no notes", async () => {
    server.use(
      http.get(`${notesUrl}/status`, () =>
        HttpResponse.json({ message: "Not Found" }, { status: 404 })
      )
    )
    renderAt("/notes")

    expect(await screen.findByText("Dashboard page")).toBeInTheDocument()
  })

  it("sends someone who may not read notes to the dashboard", async () => {
    renderAt("/notes", "VIEWER", ["organization:read"])

    expect(await screen.findByText("Dashboard page")).toBeInTheDocument()
  })
})
