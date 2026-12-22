import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { http, HttpResponse } from "msw"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { AuthResponseDto } from "@/api/generated"
import { createQueryClient } from "@/api/query-client"
import { server } from "@/test/mocks/server"
import { useAuthStore } from "@/stores/auth.store"

import { GuestBanner } from "./components/GuestBanner"
import { GuestBlockedRoute } from "./components/RouteGuards"
import { refreshForApiClient, restoreSession, signOut } from "./auth-session"
import { isGuestModeRemembered, rememberGuestMode } from "./guest-mode"
import { LoginPage } from "./pages/LoginPage"

const available = vi.hoisted(() => ({ value: true }))

vi.mock("./use-guest-availability", () => ({
  useGuestAvailability: () => available.value,
}))

const API = "http://localhost:3000/api/v1"

const guestSession: AuthResponseDto = {
  accessToken: "guest-access-token",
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
}

let refreshCalls = 0
let logoutCalls = 0

beforeEach(() => {
  available.value = true
  refreshCalls = 0
  logoutCalls = 0
  server.use(
    http.post(`${API}/auth/refresh`, () => {
      refreshCalls += 1
      return HttpResponse.json({ message: "no session" }, { status: 401 })
    }),
    http.post(`${API}/auth/logout`, () => {
      logoutCalls += 1
      return HttpResponse.json({ message: "ok" })
    })
  )
})

afterEach(() => {
  sessionStorage.clear()
  useAuthStore.getState().clearSession()
  useAuthStore.setState({ guestSessionEnded: false })
})

function renderLogin() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/dashboard" element={<div>Guest dashboard</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("guest sign-in", () => {
  it("starts a guest session and keeps only a flag, never the token", async () => {
    server.use(
      http.post(`${API}/auth/guest`, () => HttpResponse.json(guestSession))
    )
    const user = userEvent.setup()
    renderLogin()

    await user.click(screen.getByRole("button", { name: "View as guest" }))

    expect(await screen.findByText("Guest dashboard")).toBeInTheDocument()
    expect(useAuthStore.getState().accessToken).toBe("guest-access-token")
    expect(isGuestModeRemembered()).toBe(true)
    const stored = JSON.stringify({ ...sessionStorage, ...localStorage })
    expect(stored).not.toContain("guest-access-token")
    expect(localStorage).toHaveLength(0)
  })

  it("does not offer the button when the backend has guest access off", () => {
    available.value = false
    renderLogin()

    expect(
      screen.queryByRole("button", { name: "View as guest" })
    ).not.toBeInTheDocument()
  })

  it("shows the API error and stays on the sign-in page when the start fails", async () => {
    server.use(
      http.post(`${API}/auth/guest`, () =>
        HttpResponse.json({ message: "Too many requests" }, { status: 429 })
      )
    )
    const user = userEvent.setup()
    renderLogin()

    await user.click(screen.getByRole("button", { name: "View as guest" }))

    expect(await screen.findByRole("alert")).toBeInTheDocument()
    expect(useAuthStore.getState().status).not.toBe("authenticated")
    expect(isGuestModeRemembered()).toBe(false)
  })
})

describe("reload as a guest", () => {
  it("asks for a fresh guest token and does not call refresh", async () => {
    rememberGuestMode(true)
    server.use(
      http.post(`${API}/auth/guest`, () => HttpResponse.json(guestSession))
    )

    await restoreSession()

    expect(useAuthStore.getState()).toMatchObject({
      accessToken: "guest-access-token",
      status: "authenticated",
    })
    expect(refreshCalls).toBe(0)
  })

  it("shows the ended notice with Start again and does not retry on its own", async () => {
    rememberGuestMode(true)
    let startCalls = 0
    server.use(
      http.post(`${API}/auth/guest`, () => {
        startCalls += 1
        return HttpResponse.json({ message: "Daily limit" }, { status: 429 })
      })
    )

    await restoreSession()

    expect(startCalls).toBe(1)
    expect(useAuthStore.getState()).toMatchObject({
      guestSessionEnded: true,
      status: "unauthenticated",
    })
    expect(isGuestModeRemembered()).toBe(false)

    renderLogin()
    expect(
      screen.getByText("Your guest session has ended.")
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Start again" })
    ).toBeInTheDocument()
    expect(startCalls).toBe(1)
  })

  it("Start again requests a new guest session", async () => {
    useAuthStore.setState({ guestSessionEnded: true })
    server.use(
      http.post(`${API}/auth/guest`, () => HttpResponse.json(guestSession))
    )
    const user = userEvent.setup()
    renderLogin()

    await user.click(screen.getByRole("button", { name: "Start again" }))

    expect(await screen.findByText("Guest dashboard")).toBeInTheDocument()
    expect(useAuthStore.getState().guestSessionEnded).toBe(false)
  })
})

describe("guest token expiry", () => {
  it("ends the session instead of calling refresh", async () => {
    useAuthStore.getState().setSession(guestSession)
    rememberGuestMode(true)

    const token = await refreshForApiClient()

    expect(token).toBeNull()
    expect(refreshCalls).toBe(0)
    expect(useAuthStore.getState()).toMatchObject({
      accessToken: null,
      guestSessionEnded: true,
      status: "unauthenticated",
    })
    expect(isGuestModeRemembered()).toBe(false)
  })

  it("signing out as a guest makes no server call", async () => {
    useAuthStore.getState().setSession(guestSession)
    rememberGuestMode(true)

    await signOut()

    expect(logoutCalls).toBe(0)
    expect(useAuthStore.getState().status).toBe("unauthenticated")
    expect(isGuestModeRemembered()).toBe(false)
  })
})

describe("guest banner and blocked routes", () => {
  it("shows the read-only banner to guests only", () => {
    const { rerender } = render(
      <MemoryRouter>
        <GuestBanner />
      </MemoryRouter>
    )
    expect(screen.queryByRole("status")).not.toBeInTheDocument()

    useAuthStore.getState().setSession(guestSession)
    rerender(
      <MemoryRouter>
        <GuestBanner />
      </MemoryRouter>
    )

    expect(
      screen.getByText(
        "Read-only demo. Sign in with Google or GitHub for full access."
      )
    ).toBeInTheDocument()
  })

  it("sends a guest away from settings routes", async () => {
    useAuthStore.getState().setSession(guestSession)

    render(
      <MemoryRouter initialEntries={["/settings/profile"]}>
        <Routes>
          <Route element={<GuestBlockedRoute />}>
            <Route path="/settings/profile" element={<div>Profile page</div>} />
          </Route>
          <Route path="/dashboard" element={<div>Dashboard page</div>} />
        </Routes>
      </MemoryRouter>
    )

    await waitFor(() =>
      expect(screen.getByText("Dashboard page")).toBeInTheDocument()
    )
    expect(screen.queryByText("Profile page")).not.toBeInTheDocument()
  })
})
