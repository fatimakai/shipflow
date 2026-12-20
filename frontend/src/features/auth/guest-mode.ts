const GUEST_MODE_KEY = "shipflow.guest-mode"

/**
 * Only the fact that this tab was viewing as a guest is remembered, so a reload
 * can ask for a fresh guest token. The token itself is never stored.
 */
export function isGuestModeRemembered(): boolean {
  try {
    return sessionStorage.getItem(GUEST_MODE_KEY) === "1"
  } catch {
    return false
  }
}

export function rememberGuestMode(remembered: boolean) {
  try {
    if (remembered) {
      sessionStorage.setItem(GUEST_MODE_KEY, "1")
    } else {
      sessionStorage.removeItem(GUEST_MODE_KEY)
    }
  } catch {
    // Storage can be unavailable (privacy modes); guest view then simply
    // starts again from the sign-in page after a reload.
  }
}
