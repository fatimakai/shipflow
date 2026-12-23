import { isApiError } from "@/api/api-error"

export function getNoteErrorMessage(
  error: unknown,
  fallback = "Notes are temporarily unavailable. Please try again."
) {
  if (!isApiError(error)) return fallback
  if (error.statusCode === 0) {
    return "The server is unreachable. Check your connection and try again."
  }
  if (error.statusCode >= 500) return fallback
  return error.message || fallback
}
