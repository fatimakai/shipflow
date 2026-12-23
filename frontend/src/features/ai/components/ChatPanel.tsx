import { AlertCircle, Send, Square } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"

import { useAiChat } from "../use-ai-chat"
import { CitedAnswer } from "./CitedAnswer"

interface ChatPanelProps {
  maxLength: number
  /** True where workspace notes are indexed and the user may read them. */
  notesSearch?: boolean
  organizationId: string | null
}

export function ChatPanel({
  maxLength,
  notesSearch = false,
  organizationId,
}: ChatPanelProps) {
  const { error, messages, send, status, stop } = useAiChat(organizationId)
  const [draft, setDraft] = useState("")
  const [fromNotes, setFromNotes] = useState(false)
  const useNotes = notesSearch && fromNotes
  const endRef = useRef<HTMLDivElement>(null)
  const streaming = status === "streaming"

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" })
  }, [messages])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!draft.trim() || streaming) return
    const text = draft
    setDraft("")
    void send(text, { useNotes })
  }

  return (
    <section
      aria-label="AI assistant chat"
      className="flex h-[32rem] flex-col rounded-md border border-border bg-card"
    >
      <div
        aria-live="polite"
        aria-relevant="additions text"
        className="relative flex-1 space-y-3 overflow-y-auto p-4"
        role="log"
      >
        {messages.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {useNotes
              ? "Ask a question that your workspace notes can answer."
              : "Ask a question about using ShipFlow. The assistant does not see your workspace data in this chat."}
          </p>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={cn(
              "max-w-[85%] whitespace-pre-wrap rounded-md px-3 py-2 text-sm",
              message.role === "user"
                ? "ml-auto bg-primary text-primary-foreground"
                : "mr-auto border border-border bg-muted text-foreground"
            )}
          >
            <span className="sr-only">
              {message.role === "user" ? "You: " : "Assistant: "}
            </span>
            {message.sources ? (
              <CitedAnswer
                content={message.content}
                sources={message.sources}
              />
            ) : (
              message.content
            )}
            {message.role === "assistant" && message.incomplete && (
              <span className="mt-1 block text-xs text-muted-foreground">
                Response stopped early.
              </span>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {error && (
        <div
          className="mx-4 mb-2 flex items-center gap-2 rounded-md border border-danger/20 bg-danger/10 p-2.5 text-sm text-danger"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notesSearch && (
        <div className="flex items-center gap-2 border-t border-border px-3 pt-2 text-sm">
          <Switch
            aria-labelledby="ai-chat-notes-label"
            checked={fromNotes}
            onCheckedChange={setFromNotes}
          />
          <span id="ai-chat-notes-label">Answer from my notes</span>
          <span className="text-xs text-muted-foreground">
            Matching passages are sent to the AI provider.
          </span>
        </div>
      )}

      <form
        className={cn(
          "relative flex items-end gap-2 p-3",
          !notesSearch && "border-t border-border"
        )}
        onSubmit={submit}
      >
        <label className="sr-only" htmlFor="ai-chat-message">
          Message the assistant
        </label>
        <textarea
          id="ai-chat-message"
          className="max-h-32 min-h-9 flex-1 resize-none rounded-md border border-input bg-card px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
          maxLength={maxLength}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
          placeholder="Type a message"
          rows={1}
          value={draft}
        />
        {streaming ? (
          <Button type="button" variant="outline" onClick={stop}>
            <Square />
            Stop
          </Button>
        ) : (
          <Button disabled={!draft.trim() || !organizationId} type="submit">
            <Send />
            Send
          </Button>
        )}
      </form>
    </section>
  )
}
