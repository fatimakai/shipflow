import { useCallback, useEffect, useRef, useState } from "react"

import { aiApi } from "./ai-api"
import { getAiErrorMessage } from "./ai-errors"
import type { AiNoteSource } from "./ai-types"

export interface ChatMessage {
  content: string
  id: number
  incomplete?: boolean
  role: "assistant" | "user"
  /** Set on an answer drawn from notes. */
  sources?: AiNoteSource[]
}

export type ChatStatus = "idle" | "streaming"

export function useAiChat(organizationId: string | null) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [status, setStatus] = useState<ChatStatus>("idle")
  const [error, setError] = useState<string | null>(null)
  const conversationId = useRef<string | undefined>(undefined)
  const controller = useRef<AbortController | null>(null)
  const nextId = useRef(1)

  const stop = useCallback(() => controller.current?.abort(), [])

  // A different workspace is a different conversation; leaving cancels the
  // request so the server stops spending tokens.
  useEffect(
    () => () => {
      controller.current?.abort()
      conversationId.current = undefined
      setMessages([])
      setError(null)
      setStatus("idle")
    },
    [organizationId]
  )

  const send = useCallback(
    async (text: string, options: { useNotes?: boolean } = {}) => {
      const message = text.trim()
      if (!organizationId || !message || controller.current) return

      const abort = new AbortController()
      controller.current = abort
      const assistantId = nextId.current + 1
      nextId.current += 2
      setError(null)
      setStatus("streaming")
      setMessages((current) => [
        ...current,
        { content: message, id: assistantId - 1, role: "user" },
        { content: "", id: assistantId, role: "assistant" },
      ])

      const updateAssistant = (change: (message: ChatMessage) => ChatMessage) =>
        setMessages((current) =>
          current.map((item) => (item.id === assistantId ? change(item) : item))
        )

      try {
        for await (const event of aiApi.streamChat(
          organizationId,
          {
            conversationId: conversationId.current,
            message,
            ...(options.useNotes && { useNotes: true }),
          },
          abort.signal
        )) {
          if (event.type === "conversation" || event.type === "done") {
            conversationId.current = event.conversationId
          } else if (event.type === "sources") {
            updateAssistant((item) => ({ ...item, sources: event.sources }))
          } else if (event.type === "delta") {
            updateAssistant((item) => ({
              ...item,
              content: item.content + event.text,
            }))
          } else if (event.type === "error") {
            setError(event.message)
            updateAssistant((item) => ({ ...item, incomplete: true }))
          }
        }
      } catch (failure) {
        if (!abort.signal.aborted) {
          setError(getAiErrorMessage(failure))
          updateAssistant((item) => ({ ...item, incomplete: true }))
        }
      } finally {
        if (abort.signal.aborted) {
          updateAssistant((item) => ({ ...item, incomplete: true }))
        }
        // Drop an assistant bubble that never received any text.
        setMessages((current) =>
          current.filter((item) => item.id !== assistantId || item.content)
        )
        if (controller.current === abort) controller.current = null
        setStatus("idle")
      }
    },
    [organizationId]
  )

  return { error, messages, send, status, stop }
}
