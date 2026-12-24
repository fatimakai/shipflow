import { useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

import { getNoteErrorMessage } from "../note-errors"

// Mirrors the backend limits; the server is authoritative.
const TITLE_MAX_LENGTH = 200
const BODY_MAX_LENGTH = 20000

export interface NoteDraft {
  body: string
  title: string
}

interface NoteEditorDialogProps {
  /** The current text when editing; absent for a new note. */
  initial?: NoteDraft
  onClose: () => void
  onSave: (draft: NoteDraft) => Promise<unknown>
}

/** Mount it only while open, so each opening starts from `initial`. */
export function NoteEditorDialog({
  initial,
  onClose,
  onSave,
}: NoteEditorDialogProps) {
  const [title, setTitle] = useState(initial?.title ?? "")
  const [body, setBody] = useState(initial?.body ?? "")
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await onSave({ body, title })
      onClose()
    } catch (failure) {
      setError(getNoteErrorMessage(failure, "The note could not be saved."))
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit note" : "New note"}</DialogTitle>
          <DialogDescription>
            Everyone in this workspace can read it.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <div className="space-y-1.5">
            <Label htmlFor="note-title">Title</Label>
            <Input
              id="note-title"
              maxLength={TITLE_MAX_LENGTH}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="note-body">Note</Label>
            <textarea
              id="note-body"
              className="h-64 w-full resize-y rounded-md border border-input bg-card px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
              maxLength={BODY_MAX_LENGTH}
              onChange={(event) => setBody(event.target.value)}
              required
              value={body}
            />
            <p className="text-right text-xs text-muted-foreground">
              {body.length.toLocaleString()} /{" "}
              {BODY_MAX_LENGTH.toLocaleString()}
            </p>
          </div>

          {error && (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving || !title.trim() || !body.trim()}
            >
              Save note
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
