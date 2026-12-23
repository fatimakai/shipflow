import type { NoteSummaryResponseDto } from "@/api/generated"
import { Badge } from "@/components/ui/badge"

const labels: Record<NoteSummaryResponseDto["indexStatus"], string> = {
  indexed: "Searchable",
  indexing: "Indexing",
  not_indexed: "Not indexed",
}

const variants = {
  indexed: "secondary",
  indexing: "outline",
  not_indexed: "destructive",
} as const

export function NoteIndexBadge({
  status,
}: {
  status: NoteSummaryResponseDto["indexStatus"]
}) {
  return <Badge variant={variants[status]}>{labels[status]}</Badge>
}
