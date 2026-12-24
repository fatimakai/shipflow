import { Link } from "react-router-dom"

import type { AiNoteSource } from "../ai-types"

// `[1]` or `[1, 3]`, as the server leaves them.
const MARKER = /(\[\d+(?:\s*,\s*\d+)*\])/

/** An answer from notes, with its markers linked to the notes they cite. */
export function CitedAnswer({
  content,
  sources,
}: {
  content: string
  sources: AiNoteSource[]
}) {
  const byIndex = new Map(sources.map((source) => [source.index, source]))
  // True once the text points at one of the notes it was given.
  const cited = content
    .split(MARKER)
    .filter((_part, position) => position % 2 === 1)
    .some((marker) =>
      marker
        .slice(1, -1)
        .split(",")
        .some((index) => byIndex.has(Number(index)))
    )

  return (
    <>
      {content.split(MARKER).map((part, position) => {
        if (position % 2 === 0) return part

        return (
          <span key={position}>
            [
            {part
              .slice(1, -1)
              .split(",")
              .map(Number)
              .map((index, item) => {
                const source = byIndex.get(index)
                return (
                  <span key={index}>
                    {item > 0 && ", "}
                    {source ? (
                      <Link
                        aria-label={`Source ${index}: ${source.title}`}
                        className="font-medium underline underline-offset-2"
                        to={`/notes/${source.noteId}`}
                      >
                        {index}
                      </Link>
                    ) : (
                      index
                    )}
                  </span>
                )
              })}
            ]
          </span>
        )
      })}

      {sources.length > 0 && (
        <div className="mt-2 border-t border-border pt-2 text-xs text-muted-foreground">
          <p className="font-semibold">
            {cited ? "Sources" : "Notes searched"}
          </p>
          <ul>
            {sources.map((source) => (
              <li key={source.index}>
                [{source.index}]{" "}
                <Link
                  className="underline underline-offset-2"
                  to={`/notes/${source.noteId}`}
                >
                  {source.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
