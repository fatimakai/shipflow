import { ArrowLeft, Pencil, RefreshCw, RotateCw, Trash2 } from "lucide-react"
import { useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { NoteEditorDialog } from "@/features/notes/components/NoteEditorDialog"
import { NoteIndexBadge } from "@/features/notes/components/NoteIndexBadge"
import { getNoteErrorMessage } from "@/features/notes/note-errors"
import { formatNoteByline } from "@/features/notes/note-format"
import {
  useNote,
  useNoteActions,
  useNotesStatus,
} from "@/features/notes/note-queries"
import { useActiveOrganization } from "@/features/organizations/organization-queries"

export function NoteDetail() {
  const { noteId = "" } = useParams()
  const navigate = useNavigate()
  const organization = useActiveOrganization()
  const organizationId = organization?.id ?? null
  const status = useNotesStatus(organization)
  const note = useNote(organizationId, noteId)
  const actions = useNoteActions(organizationId ?? "")
  const [editing, setEditing] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const indexing = status.data?.indexingEnabled === true

  const fail = (failure: unknown) => toast.error(getNoteErrorMessage(failure))

  const remove = async () => {
    try {
      await actions.remove.mutateAsync(noteId)
      toast.success("Note deleted")
      void navigate("/notes")
    } catch (failure) {
      fail(failure)
    }
  }

  const reindex = async () => {
    try {
      await actions.reindex.mutateAsync(noteId)
      toast.success("Indexing started")
    } catch (failure) {
      fail(failure)
    }
  }

  return (
    <div className="space-y-6">
      <Link
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:underline"
        to="/notes"
      >
        <ArrowLeft className="size-4" />
        All notes
      </Link>

      {note.isPending ? (
        <div className="space-y-3" aria-label="Loading note" role="status">
          <Skeleton className="h-8 w-1/2" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : note.isError ? (
        <p
          className="rounded-md border border-danger/20 bg-danger/10 p-3 text-sm text-danger"
          role="alert"
        >
          {getNoteErrorMessage(note.error)}
        </p>
      ) : (
        <article className="space-y-4">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
            <div className="min-w-0">
              <h1 className="break-words font-heading text-2xl font-bold">
                {note.data.title}
              </h1>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                {formatNoteByline(note.data)}
                {indexing && <NoteIndexBadge status={note.data.indexStatus} />}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                onClick={() => void note.refetch()}
                aria-label="Refresh note"
                title="Refresh"
              >
                <RefreshCw />
              </Button>
              {note.data.canEdit && (
                <>
                  {indexing && note.data.indexStatus !== "indexing" && (
                    <Button
                      variant="outline"
                      disabled={actions.reindex.isPending}
                      onClick={() => void reindex()}
                    >
                      <RotateCw />
                      Index again
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => setEditing(true)}>
                    <Pencil />
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => setConfirmingDelete(true)}
                  >
                    <Trash2 />
                    Delete
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="whitespace-pre-wrap break-words rounded-md border border-border bg-card p-4 text-sm leading-relaxed">
            {note.data.body}
          </div>

          {editing && (
            <NoteEditorDialog
              initial={note.data}
              onClose={() => setEditing(false)}
              onSave={async (draft) => {
                await actions.update.mutateAsync({ noteId, body: draft })
                toast.success("Note saved")
              }}
            />
          )}
        </article>
      )}

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this note?</DialogTitle>
            <DialogDescription>
              It is removed for everyone, along with its search index. This
              cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmingDelete(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={actions.remove.isPending}
              onClick={() => void remove()}
            >
              Delete note
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
