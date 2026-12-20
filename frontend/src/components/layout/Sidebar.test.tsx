import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { useAiAvailability } from "@/features/ai/use-ai-status"
import { useAuthStore } from "@/stores/auth.store"

import { Sidebar } from "./Sidebar"

vi.mock("@/features/ai/use-ai-status", () => ({ useAiAvailability: vi.fn() }))
vi.mock("@/features/organizations/organization-queries", () => ({
  useActiveOrganization: () => ({
    id: "org-1",
    currentUserCapabilities: ["ai:use", "file:read"],
  }),
}))
vi.mock("@/features/organizations/components/OrganizationSwitcher", () => ({
  OrganizationSwitcher: () => null,
}))
vi.mock("./ApiHealthIndicator", () => ({ ApiHealthIndicator: () => null }))

const useAvailability = vi.mocked(useAiAvailability)

function renderSidebar() {
  render(
    <MemoryRouter>
      <Sidebar isOpen close={() => undefined} />
    </MemoryRouter>
  )
}

beforeEach(() => useAvailability.mockReset())

describe("Sidebar AI menu item", () => {
  it("shows the Assistant link when the backend reports AI as available", () => {
    useAvailability.mockReturnValue(true)

    renderSidebar()

    expect(screen.getByRole("link", { name: /assistant/i })).toBeInTheDocument()
  })

  it("hides the Assistant link when the backend reports AI as off", () => {
    useAvailability.mockReturnValue(false)

    renderSidebar()

    expect(
      screen.queryByRole("link", { name: /assistant/i })
    ).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeInTheDocument()
  })
})

describe("Sidebar for a read-only guest", () => {
  it("hides the Settings section and offers to exit guest view", () => {
    useAvailability.mockReturnValue(false)
    useAuthStore.getState().setSession({
      accessToken: "guest-token",
      expiresIn: 1800,
      tokenType: "Bearer",
      user: {
        avatarUrl: null,
        displayName: "Guest reviewer",
        email: "guest@demo.shipflow.invalid",
        emailVerified: true,
        id: "4f0b0b3e-8a39-4c1e-9d4e-0c2f2d3b6a11",
        isGuest: true,
      },
    })

    renderSidebar()

    expect(screen.queryByText("General")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("link", { name: /profile/i })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Exit guest view" })
    ).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /dashboard/i })).toBeInTheDocument()

    useAuthStore.getState().clearSession()
  })
})
