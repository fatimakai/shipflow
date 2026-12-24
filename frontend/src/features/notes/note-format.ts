import type { NoteSummaryResponseDto } from "@/api/generated"

export function formatNoteByline(note: NoteSummaryResponseDto) {
  const edited = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(note.updatedAt))

  const author = note.author?.displayName ?? "A former or unnamed member"
  return `${author} · edited ${edited}`
}
