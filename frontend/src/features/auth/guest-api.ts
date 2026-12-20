import { apiClient } from "@/api/api-client"
import type {
  AuthResponseDto,
  GuestAvailabilityResponseDto,
} from "@/api/generated"

export const guestApi = {
  /** 404 unless the read-only guest demo is switched on. */
  availability: () =>
    apiClient.get<GuestAvailabilityResponseDto>("/auth/guest"),
  /** A short-lived token with no refresh token and no cookie. */
  start: () => apiClient.post<AuthResponseDto>("/auth/guest"),
}
