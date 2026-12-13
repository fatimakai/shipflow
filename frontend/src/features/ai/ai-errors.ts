import { isApiError } from "@/api/api-error"

export function getAiErrorMessage(
  error: unknown,
  fallback = "The assistant is temporarily unavailable. Please try again."
) {
  if (!isApiError(error)) return fallback

  switch (error.statusCode) {
    case 0:
      return "The assistant is unreachable. Check your connection and try again."
    case 400:
      return error.message || "That message could not be sent."
    case 403:
      return "Your role does not allow using the AI assistant."
    case 429:
      return error.message.includes("budget")
        ? "This workspace has used its daily AI allowance. Try again tomorrow."
        : "You're sending messages too quickly. Wait a moment and try again."
    case 503:
      return "The AI assistant is not configured for this deployment."
    case 504:
      return "The assistant took too long to respond. Please try again."
    default:
      return fallback
  }
}
