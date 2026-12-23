import { ActivitySummaryCard } from "@/features/ai/components/ActivitySummaryCard"
import { ChatPanel } from "@/features/ai/components/ChatPanel"
import { useNotesStatus } from "@/features/notes/note-queries"
import { useActiveOrganization } from "@/features/organizations/organization-queries"

// Mirrors the backend AI_MAX_INPUT_CHARS default; the server is authoritative.
const MESSAGE_MAX_LENGTH = 4000

export function Assistant() {
  const organization = useActiveOrganization()
  const organizationId = organization?.id ?? null
  const notes = useNotesStatus(organization)

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-bold">AI assistant</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Ask questions and summarise activity for{" "}
          {organization?.name ?? "your workspace"}. Responses may be inaccurate.
        </p>
      </div>

      <ActivitySummaryCard organizationId={organizationId} />
      <ChatPanel
        maxLength={MESSAGE_MAX_LENGTH}
        notesSearch={notes.data?.indexingEnabled === true}
        organizationId={organizationId}
      />
    </div>
  )
}
