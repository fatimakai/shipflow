# ADR 0016: AI Assistant, Phase 1

## Status

Accepted on 2026-12-13 (Phase 1 only: streaming chat and one structured output).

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
  counts are the only usage source; nothing is estimated. Conversations are
  private to the user who created them. Messages are retained until the
  organization or user is deleted; there is no retention job, to avoid
  background database activity on the free Neon tier.
- The routes remain available in the public demo by explicit product decision.
  To bound spend there, each organization has a daily token budget
  (`AI_DAILY_TOKEN_LIMIT_PER_ORG`, checked before each call, so one response
  can overshoot it) and each route is rate limited per client.

## Consequences

- A request cancelled before the provider reports usage costs tokens that are
  not recorded, so the budget is a guardrail, not exact accounting.
- Reasoning models may spend part of `AI_MAX_OUTPUT_TOKENS` on hidden
  reasoning, so too low a cap can yield short or empty answers.
- The model name default is unverified against a live account; set
  `OPENAI_MODEL` to a model the key can use.
- Whether Render and Cloudflare Pages pass the stream through without
  buffering has not been verified in a deployment.
- Not in Phase 1: conversation history UI, tools or retrieval, and any action
  that changes workspace data.
