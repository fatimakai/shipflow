import { isApiError } from "@/api/api-error"
import type { AuthResponseDto } from "@/api/generated"
import { queryClient } from "@/api/query-client"
import { useAuthStore } from "@/stores/auth.store"
import { useOrganizationStore } from "@/stores/organization.store"

import { authApi } from "./auth-api"
import { getAuthErrorMessage } from "./auth-errors"
import { guestApi } from "./guest-api"
import { isGuestModeRemembered, rememberGuestMode } from "./guest-mode"

let restorePromise: Promise<void> | null = null

export function applyAuthentication(authentication: AuthResponseDto) {
  useAuthStore.getState().setSession(authentication)
}

export function clearSessionState() {
  rememberGuestMode(false)
  useAuthStore.getState().clearSession()
  useOrganizationStore.getState().clearActiveOrganization()
  queryClient.clear()
}

/**
 * Starts a read-only guest session. The access token stays in memory only;
 * the tab remembers just that it is a guest so a reload can ask again.
 */
export async function startGuestSession() {
  const authentication = await guestApi.start()

  rememberGuestMode(true)
  applyAuthentication(authentication)
}

/** A guest token cannot be renewed: show the notice and stop. No retry. */
export function endGuestSession() {
  clearSessionState()
  useAuthStore.getState().markGuestSessionEnded()
}

export function restoreSession() {
  if (restorePromise) {
    return restorePromise
  }

  useAuthStore.getState().beginRestore()

  if (isGuestModeRemembered()) {
    restorePromise = guestApi
      .start()
      .then(applyAuthentication)
      .catch(endGuestSession)
      .finally(() => {
        restorePromise = null
      })

    return restorePromise
  }

  restorePromise = authApi
    .refresh()
    .then(applyAuthentication)
    .catch((error: unknown) => {
      if (isApiError(error) && error.statusCode === 401) {
        clearSessionState()
        return
      }

      useAuthStore
        .getState()
        .setRestoreError(
          getAuthErrorMessage(error, "Unable to restore your session.")
        )
    })
    .finally(() => {
      restorePromise = null
    })

  return restorePromise
}

export async function refreshForApiClient() {
  if (useAuthStore.getState().user?.isGuest) {
    endGuestSession()
    return null
  }

  try {
    const authentication = await authApi.refresh()
    applyAuthentication(authentication)
    return authentication.accessToken
  } catch (error) {
    clearSessionState()
    throw error
  }
}

export async function signOut() {
  if (useAuthStore.getState().user?.isGuest) {
    // A guest has no refresh session to revoke.
    clearSessionState()
    return
  }

  try {
    await authApi.logout()
  } finally {
    clearSessionState()
  }
}

export async function signOutAll() {
  try {
    await authApi.logoutAll()
  } finally {
    clearSessionState()
  }
}
