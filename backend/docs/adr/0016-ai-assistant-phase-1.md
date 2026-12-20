# ADR 0016: AI Assistant, Phase 1

## Status

Accepted on 2026-12-13 (Phase 1 only: streaming chat and one structured output).
Amended on 2026-12-20 with a second, OpenAI-compatible provider (see
"Amendment: provider options"), and again for the Gemini findings (see "Amendment:
Gemini free tier"); the text below is updated where it changed.

## Decision

- Use OpenAI through the official `openai` SDK and the Responses API, behind a
  small `AiProvider` interface so tests and e2e runs use a fake and never reach
  the network. The API key, model and limits are validated environment
  variables; an empty key disables the feature with `503`.
- Gate both routes with a new `ai:use` capability for Owner, Admin and Member.
  Viewers are excluded because each call costs money. Non-members receive `404`
  from the existing tenancy guard.
- `POST .../ai/chat` streams server-sent events. The handler opts out of the
  global request timeout and enforces `AI_REQUEST_TIMEOUT_MS` itself, caps
  output with `AI_MAX_OUTPUT_TOKENS`, and aborts the provider call when the
  client disconnects. Errors before streaming are normal JSON errors; errors
  after it starts become an `error` event and are still audited as failures.
- `POST .../ai/activity-summary` reads aggregated audit-log counts for the
  organization, requests strict JSON-schema output and validates the reply with
  Joi before returning it. No actor, IP, user agent or metadata is sent.
- Store `AiConversation`, `AiMessage` and `AiUsage`. Provider-reported token
  counts are used when present; otherwise usage is estimated (see the
  amendment). Conversations are
  private to the user who created them. Messages are retained until the
  organization or user is deleted; there is no retention job, to avoid
  background database activity on the free Neon tier.
- The routes remain available in the public demo by explicit product decision.
  To bound spend there, each organization has a daily token budget
  (`AI_DAILY_TOKEN_LIMIT_PER_ORG`, checked before each call, so one response
  can overshoot it) and each route is rate limited per client.

## Consequences

- A request that fails or is cancelled before producing any output is not
  recorded, and estimated usage is approximate, so the budget is a guardrail,
  not exact accounting.
- Reasoning models may spend part of `AI_MAX_OUTPUT_TOKENS` on hidden
  reasoning, so too low a cap can yield short or empty answers.
- The model name default is unverified against a live account; set
  `OPENAI_MODEL` to a model the key can use.
- Whether Render and Cloudflare Pages pass the stream through without
  buffering has not been verified in a deployment.
- Not in Phase 1: conversation history UI, tools or retrieval, and any action
  that changes workspace data.

## Amendment: provider options (2026-12-20)

### Decision

- `AI_PROVIDER=openai|compatible` selects the provider behind the same
  `AiProvider` interface. `openai` is unchanged. `compatible` uses the OpenAI
  SDK's chat-completions API against `AI_BASE_URL` with `AI_API_KEY`, so free
  hosted tiers and self-hosted servers that copy that API can be used.
  `AI_MODEL` names the model for either provider and defaults to
  `OPENAI_MODEL`.
- Streaming requests `stream_options.include_usage`; a server that never sends
  usage still completes normally, with usage unreported.
- Activity-summary output tries `json_schema`, then `json_object`, then a
  prompt that embeds the schema, moving down on `400`, `404` or `422` and
  remembering the working mode. The existing validation still decides whether
  the output is usable, and invalid output is `502`.
- `AI_ENABLED` (default `true`; documented as `false` for the public demo)
  switches the routes off with `503`. `GET .../ai/status` lets the frontend hide
  the Assistant menu item when the feature is off or unconfigured.
- `AI_GLOBAL_DAILY_REQUEST_LIMIT` (default 1000) caps recorded AI calls across
  all organizations per UTC day, because free tiers share one quota.
- When a provider reports no usage, usage is estimated as characters / 4 and
  logged as `ai.usage.estimated`, so the budgets keep working. The `done` event
  still reports only what the provider sent.

### Consequences

- The shared quota of a free provider is outside this system's view. The global
  cap counts only this deployment's recorded calls, and a provider that runs out
  of quota fails requests with `502` regardless of the cap.
- Estimates can be wrong by a wide margin for non-English text or code.
- The compatible provider is tested with fake clients only. Real servers differ
  in which options they accept, so a given provider is UNVERIFIED until run
  against it.
- A global cap on recorded calls is approximate: calls that fail or are
  cancelled before producing output are not counted.

## Amendment: Gemini free tier (2026-12-20)

### Findings

Read from Google's documentation on 2026-12-20. The `ai.google.dev` pages now
redirect to `aistudio.google.com/docs/{openai,pricing,models,rate-limits}`, and
none shows a last-updated date.

- Stated: the OpenAI-compatible base URL is
  `https://generativelanguage.googleapis.com/v1beta/openai/`; OpenAI library
  support is described as beta; `gemini-3.8-flash` and `gemini-3.6-flash` are
  "Free of charge" on the free tier and stable on the models page; free-tier
  content is used to improve Google's products; limits are per project, reset at
  midnight Pacific time and are not guaranteed.
- UNVERIFIED: which free models stream through the compatible endpoint; the raw
  `response_format` shape for JSON-schema output (only an SDK helper is shown);
  whether `stream_options.include_usage` is accepted and returns usage (only a
  code example mentions it); and the free-tier request and token limits for text
  models (shown only in the user's AI Studio dashboard).
- Part of the pricing page was only available as a summary, so free-tier models
  other than the ones named above are not relied on.

### Decision

- Do not call Gemini "supported" or "tested". The repository carries a commented
  `.env.example` example only, and no default changes.
- `ai:smoke` is the way to verify a provider: it sends one tiny JSON request and
  one tiny streaming request and reports status, model, usage and a reply
  preview without printing secrets. A pass for Gemini is what would move these
  items out of UNVERIFIED.
- A compatible server that rejects `stream_options` with `400` or `422` gets one
  retry without it, remembered for later calls. Its usage is then estimated
  (characters / 4), which is how the budgets and the global request cap keep
  counting it.

### Consequences

- Free-tier prompts may be used by Google to improve its products, so no real
  customer data should go through a free-tier key. This matters for the public
  demo, where `AI_ENABLED=false` remains the safe setting unless the data is
  known to be fictional.
- Model names and limits can change without notice; the example may go stale.
