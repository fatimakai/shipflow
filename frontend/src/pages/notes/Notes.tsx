import { Plus, RefreshCw } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { NoteEditorDialog } from "@/features/notes/components/NoteEditorDialog"
import { NoteIndexBadge } from "@/features/notes/components/NoteIndexBadge"
import { getNoteErrorMessage } from "@/features/notes/note-errors"
import { formatNoteByline } from "@/features/notes/note-format"
import {
  useNoteActions,
  useNotes,
  useNotesStatus,
} from "@/features/notes/note-queries"
import { hasOrganizationCapability } from "@/features/organizations/organization-capabilities"
import { useActiveOrganization } from "@/features/organizations/organization-queries"

export function Notes() {
  const organization = useActiveOrganization()
  const organizationId = organization?.id ?? null
  const [pagination, setPagination] = useState({ organizationId, page: 1 })
  const [creating, setCreating] = useState(false)
  const page =
    pagination.organizationId === organizationId ? pagination.page : 1
  const setPage = (next: number) =>
    setPagination({ organizationId, page: next })

  const status = useNotesStatus(organization)
  const notes = useNotes(organizationId, page)
  const actions = useNoteActions(organizationId ?? "")
  const canWrite = hasOrganizationCapability(organization, "note:write")
  const indexing = status.data?.indexingEnabled === true
  const totalPages = notes.data?.pagination.totalPages ?? 0

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-heading text-2xl font-bold">Notes</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Shared notes for {organization?.name ?? "your workspace"}.
            {status.data &&
              ` ${status.data.noteCount} of ${status.data.maxNotes} used.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            onClick={() => void notes.refetch()}
            aria-label="Refresh notes"
            title="Refresh"
          >
            <RefreshCw />
          </Button>
          {canWrite && (
            <Button onClick={() => setCreating(true)}>
              <Plus />
              New note
            </Button>
          )}
        </div>
      </div>

      {indexing && (
        <p className="rounded-md border border-border bg-muted p-3 text-xs text-muted-foreground">
          Saved notes are sent to the configured AI provider so the assistant
          can search them. Do not put passwords, keys or personal data in them.
        </p>
      )}

      {notes.isPending ? (
        <div className="space-y-2" aria-label="Loading notes" role="status">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : notes.isError ? (
        <div
          className="flex items-center justify-between gap-3 rounded-md border border-danger/20 bg-danger/10 p-3 text-sm text-danger"
          role="alert"
        >
          <span>{getNoteErrorMessage(notes.error)}</span>
          <Button variant="outline" onClick={() => void notes.refetch()}>
            Try again
          </Button>
        </div>
      ) : notes.data.items.length === 0 ? (
        <p className="rounded-md border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          No notes yet.
          {canWrite && " Write the first one to share it with your team."}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-card">
          {notes.data.items.map((note) => (
            <li key={note.id} className="space-y-1 p-4">
              <div className="flex items-start justify-between gap-3">
                <Link
                  className="min-w-0 break-words font-heading font-semibold underline-offset-4 hover:underline"
                  to={`/notes/${note.id}`}
                >
                  {note.title}
                </Link>
                {indexing && <NoteIndexBadge status={note.indexStatus} />}
              </div>
              <p className="line-clamp-2 break-words text-sm text-muted-foreground">
                {note.excerpt}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatNoteByline(note)}
              </p>
            </li>
          ))}
        </ul>
      )}

      {totalPages > 1 && (
        <nav
          aria-label="Notes pages"
          className="flex items-center justify-end gap-3 text-sm"
        >
          <Button
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <span>
            Page {page} of {totalPages}
          </span>
          <Button
            variant="outline"
            disabled={page >= totalPages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </nav>
      )}

      {creating && organizationId && (
        <NoteEditorDialog
          onClose={() => setCreating(false)}
          onSave={async (draft) => {
            await actions.create.mutateAsync(draft)
            setPage(1)
            toast.success("Note saved")
          }}
        />
      )}
    </div>
  )
}
