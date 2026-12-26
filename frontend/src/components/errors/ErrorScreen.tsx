import { TriangleAlert } from "lucide-react"

import { ShipFlowLogo } from "@/components/brand/ShipFlowLogo"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface ErrorScreenProps {
  /** Takes over the whole window, for errors outside the signed-in layout. */
  fullPage?: boolean
}

export function ErrorScreen({ fullPage = false }: ErrorScreenProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-6 px-4 text-center",
        fullPage ? "min-h-screen bg-background" : "min-h-96"
      )}
    >
      {fullPage && <ShipFlowLogo size="large" />}

      <div
        role="alert"
        className="w-full max-w-md rounded-lg border border-border bg-card p-8"
      >
        <TriangleAlert
          className="mx-auto h-8 w-8 text-primary"
          aria-hidden="true"
        />
        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight text-foreground">
          Something went wrong
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This page could not be shown. Reload it to try again.
        </p>

        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button size="lg" onClick={() => window.location.reload()}>
            Reload page
          </Button>
          <Button
            size="lg"
            variant="outline"
            onClick={() => window.location.assign("/dashboard")}
          >
            Go to dashboard
          </Button>
        </div>
      </div>
    </div>
  )
}
