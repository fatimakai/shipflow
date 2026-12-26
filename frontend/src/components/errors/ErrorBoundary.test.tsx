import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Link, MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ErrorBoundary } from "./ErrorBoundary"
import { ErrorScreen } from "./ErrorScreen"
import { RouteErrorBoundary } from "./RouteErrorBoundary"

function BrokenPage(): never {
  throw new Error("internal detail that must not be shown")
}

function renderRoutes(start: string) {
  return render(
    <MemoryRouter initialEntries={[start]}>
      <nav>
        <Link to="/broken">Broken</Link>
        <Link to="/working">Working</Link>
      </nav>
      <RouteErrorBoundary>
        <Routes>
          <Route path="/broken" element={<BrokenPage />} />
          <Route path="/working" element={<p>Working page</p>} />
        </Routes>
      </RouteErrorBoundary>
    </MemoryRouter>
  )
}

describe("error boundaries", () => {
  beforeEach(() => {
    // React reports every caught error to the console.
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(cleanup)

  it("shows the error screen without the error details", () => {
    render(
      <ErrorBoundary fallback={<ErrorScreen fullPage />}>
        <BrokenPage />
      </ErrorBoundary>
    )

    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong")
    expect(screen.getByRole("button", { name: "Reload page" })).toBeVisible()
    expect(document.body).not.toHaveTextContent("internal detail")
  })

  it("keeps the navigation and recovers on another page", async () => {
    const user = userEvent.setup()
    renderRoutes("/broken")

    expect(screen.getByRole("alert")).toBeVisible()
    await user.click(screen.getByRole("link", { name: "Working" }))

    expect(screen.getByText("Working page")).toBeVisible()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("catches a page that breaks after a navigation", async () => {
    const user = userEvent.setup()
    renderRoutes("/working")

    await user.click(screen.getByRole("link", { name: "Broken" }))

    expect(screen.getByRole("alert")).toBeVisible()
  })
})
