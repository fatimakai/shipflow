import { QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { OrganizationResponseDto } from "@/api/generated"
import { createQueryClient } from "@/api/query-client"

import { aiApi } from "./ai-api"
import { useAiAvailability } from "./use-ai-status"

vi.mock("./ai-api", () => ({ aiApi: { getStatus: vi.fn() } }))

const getStatus = vi.mocked(aiApi.getStatus)

function organization(capabilities: string[]): OrganizationResponseDto {
  return {
    id: "org-1",
    currentUserCapabilities: capabilities,
  } as unknown as OrganizationResponseDto
}

let client = createQueryClient()

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  client = createQueryClient()
  getStatus.mockReset()
})

describe("useAiAvailability", () => {
  it("is true when the backend reports the assistant as enabled", async () => {
    getStatus.mockResolvedValue({ enabled: true })

    const { result } = renderHook(
      () => useAiAvailability(organization(["ai:use"])),
      { wrapper }
    )

    await waitFor(() => expect(result.current).toBe(true))
    expect(getStatus).toHaveBeenCalledWith("org-1")
  })

  it("stays false when the backend reports the assistant as off", async () => {
    getStatus.mockResolvedValue({ enabled: false })

    const { result } = renderHook(
      () => useAiAvailability(organization(["ai:use"])),
      { wrapper }
    )

    await waitFor(() => expect(getStatus).toHaveBeenCalled())
    expect(result.current).toBe(false)
  })

  it("stays false when the status request fails", async () => {
    getStatus.mockRejectedValue(new Error("boom"))

    const { result } = renderHook(
      () => useAiAvailability(organization(["ai:use"])),
      { wrapper }
    )

    await waitFor(() => expect(getStatus).toHaveBeenCalled())
    expect(result.current).toBe(false)
  })

  it("does not ask the backend without the ai:use capability", () => {
    const { result } = renderHook(
      () => useAiAvailability(organization(["file:read"])),
      { wrapper }
    )

    expect(result.current).toBe(false)
    expect(getStatus).not.toHaveBeenCalled()
  })

  it("does nothing without an active organization", () => {
    const { result } = renderHook(() => useAiAvailability(null), { wrapper })

    expect(result.current).toBe(false)
    expect(getStatus).not.toHaveBeenCalled()
  })
})
