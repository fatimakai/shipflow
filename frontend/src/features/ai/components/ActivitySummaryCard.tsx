import { useMutation } from "@tanstack/react-query"
import { AlertCircle, Sparkles } from "lucide-react"

import { Button } from "@/components/ui/button"

import { aiApi } from "../ai-api"
import { getAiErrorMessage } from "../ai-errors"

const SUMMARY_DAYS = 7

export function ActivitySummaryCard({
  organizationId,
}: {
  organizationId: string | null
}) {
  const summary = useMutation({
    mutationFn: () => aiApi.summariseActivity(organizationId!, SUMMARY_DAYS),
  })

  return (
    <section
      aria-labelledby="activity-summary-heading"
      className="space-y-3 rounded-md border border-border bg-card p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2
            id="activity-summary-heading"
            className="font-heading font-semibold"
          >
            Workspace activity summary
          </h2>
          <p className="text-xs text-muted-foreground">
            Summarises the last {SUMMARY_DAYS} days of audit-log counts. Only
            event types and counts are sent to the AI provider.
          </p>
        </div>
        <Button
          disabled={!organizationId || summary.isPending}
          onClick={() => summary.mutate()}
          variant="outline"
        >
          <Sparkles />
          {summary.isPending ? "Summarising…" : "Summarise"}
        </Button>
      </div>

      {summary.isError && (
        <div
          className="flex items-center gap-2 rounded-md border border-danger/20 bg-danger/10 p-2.5 text-sm text-danger"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{getAiErrorMessage(summary.error)}</span>
        </div>
      )}

      {summary.data && (
        <div className="space-y-3 text-sm" aria-live="polite">
          <p className="font-medium">{summary.data.headline}</p>
          <p className="text-xs text-muted-foreground">
            {summary.data.eventCount} events in the last{" "}
            {summary.data.periodDays} days
            {summary.data.aiGenerated ? "" : " (no AI call was needed)"}
          </p>
          {summary.data.highlights.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Highlights
              </h3>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {summary.data.highlights.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {summary.data.risks.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Worth a look
              </h3>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {summary.data.risks.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
