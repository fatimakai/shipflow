import type { ReactNode } from "react"
import { useLocation } from "react-router-dom"

import { ErrorBoundary } from "./ErrorBoundary"
import { ErrorScreen } from "./ErrorScreen"

/** Keeps a broken page inside the layout; any navigation tries again. */
export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { key } = useLocation()

  return (
    <ErrorBoundary resetKey={key} fallback={<ErrorScreen />}>
      {children}
    </ErrorBoundary>
  )
}
