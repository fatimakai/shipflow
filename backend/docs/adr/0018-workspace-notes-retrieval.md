# ADR 0018: Workspace notes and answers from them

## Status

Accepted on 2026-12-24. Builds on [ADR 0016](0016-ai-assistant-phase-1.md).

## Context

The assistant from ADR 0016 cannot see workspace data. This adds a first
source it can use: short notes written by members, retrieved per question and
cited in the answer. The constraints are the existing ones: tenants must never
see each other's data, the public demo must not change, a free Neon database
must be able to sleep, and free AI tiers have small quotas.

## Decision

### Data and access

- `notes`, `note_chunks` and `note_ingest_jobs` each carry `organization_id`.
  Chunks and jobs reference `(note_id, organization_id)` together, so a row
  cannot be filed under another tenant, and both go when the note is deleted
  (`ON DELETE CASCADE`).
- `note:read` for every role, `note:write` for Member and above (own notes),
  `note:manage` for Admin and Owner (any note). Creates, edits and deletes are
  audited. Guests are denied every notes route.
- Per organization: `NOTES_MAX_PER_ORG` (200) and
  `NOTES_MAX_TOTAL_BODY_CHARS_PER_ORG` (1,000,000), enforced under an advisory
  lock and answered with `409`. One note holds at most 20,000 characters.
- In the `public-demo` profile `AI_ENABLED` now defaults to `false`, and the
  notes routes answer `404` unless it is `true`. The frontend learns this from
  `GET notes/status` and shows no menu item or page.

### Indexing

- Saving writes a job row with the note. Indexing then runs in the API process
  without delaying the response, plus one sweep at startup for unfinished work.
  There is no queue, cron or timer.
- Notes are split into pieces of 1,500 characters overlapping by 200, embedded
  16 at a time.
- An edit drops the old pieces in the same transaction. A result for text that
  changed while it was being embedded is discarded.
- A failure never fails the save: the note shows "Not indexed", and
  `POST notes/:noteId/reindex` tries again. The job row and the logs hold a
  short reason, never note text.
- Indexing has its own daily token allowance per organization
  (`AI_EMBEDDING_DAILY_TOKEN_LIMIT_PER_ORG`, 30,000), so editing notes cannot
  use up the assistant's budget. Every embedding request is recorded in
  `ai_usage` (`embedding_ingest` or `embedding_query`) and counts towards
  `AI_GLOBAL_DAILY_REQUEST_LIMIT`.

### Embeddings

- One `EmbeddingProvider` over the OpenAI `/embeddings` API, using the key and
  base URL of `AI_PROVIDER`. Off while `AI_EMBEDDING_MODEL` is empty.
- Stored vectors have 768 dimensions. A longer vector is cut to 768 and
  normalized to unit length; a shorter one is an error. A batch that returns
  the wrong number of vectors is retried one text per request.
- `gemini-embedding-2` gets Google's retrieval prefixes
  (`task: search result | query: {text}` and `title: {title} | text: {text}`),
  replaceable with `AI_EMBEDDING_QUERY_TEMPLATE` and
  `AI_EMBEDDING_DOCUMENT_TEMPLATE`.

### Retrieval and answers

- Parameterized SQL with the organization id from the verified request, applied
  to both the chunks and the notes. Chunks that no longer match their note,
  come from another embedding model or belong to a deleted organization are
  skipped. The five closest pieces are used.
- Exact search with a B-tree index on `organization_id`, and **no vector
  index**: an organization has at most a few hundred to a thousand pieces,
  exact search has perfect recall, and a filtered approximate index can return
  too few rows. Revisit if the limits grow by orders of magnitude.
- `AI_RETRIEVAL_MIN_SIMILARITY` is off unless set; a useful value depends on the
  model.
- Note text travels as JSON in the user turn, never in the instructions. The
  model is told to treat it as data, to cite `[n]`, and to answer "Not found in
  your notes." when the sources do not answer. With no sources the reply is
  given without calling the model.
- The server removes any `[n]` marker that matches no source, from the stream
  and from what is stored, and sends the sources as a `sources` event.
- Earlier answers drawn from notes are not sent to the model again.

### Row-level security: deliberately deferred

PostgreSQL RLS would be a second barrier behind the `organization_id` filters.
It is not added, because it would not protect anything as the application
connects today: the local role is a superuser and Neon's default role has
`BYPASSRLS` ([Neon roles](https://neon.com/docs/manage/roles)). Making it real
needs a second, restricted database role, separate connection settings for
migrations and the application, and the tenant set inside every transaction.
That is a change to the whole data layer with its own risk of breaking a live
demo, and belongs in its own piece of work. Until then isolation rests on the
filters, the composite foreign keys and the cross-tenant tests.

## Consequences

- **Note text leaves the system** when embeddings are on: every saved note, and
  each question, goes to the configured provider. Google's
  [terms](https://aistudio.google.com/docs/terms) say unpaid-tier content may be
  used to improve its products and read by reviewers, and require paid services
  for API clients offered to users in the EEA, Switzerland or the UK. Do not
  turn this on for the public demo with a free key.
- Separating data from instructions lowers, but cannot remove, the chance that
  a note steers an answer. The assistant has no tools and only sees the asking
  organization's notes, so the reach of a hostile note is that answer's text.
- Changing the embedding model hides existing notes from search until each is
  indexed again; changing a template does not mark anything, so re-index by
  hand. There is no bulk re-index.
- Many tiny edits can still use up the shared daily request limit, since
  indexing requests count towards it.
- A follow-up question searches with its own words only, and the model does not
  see its earlier notes answers.
- A job that has failed three times waits for a manual re-index.
- The page does not poll: a note shows "Indexing" until refreshed.
- Text such as `items[0]` in an answer from notes is taken for a citation and
  removed.
- The database image changes to `pgvector/pgvector:0.8.7-pg18-trixie`
  (PostgreSQL with the `vector` extension).

## Verified and not verified (2026-12-24)

Verified locally with PostgreSQL 18.7 and pgvector 0.8.7, **using fake
providers only**: the migration on the local database, tenant isolation at the
SQL layer and through the chat endpoint, roles and limits, both deployment
profiles, indexing, failures, the startup sweep, citation filtering, and the
pages in a browser against a local stand-in server.

Verified on a Neon branch of the public-demo database, run by the owner: the
migration applies with the role that runs migrations, `vector` is 0.8.7 and the
three tables exist.

Verified with `gemini-embedding-2` by one `pnpm ai:smoke` run by the owner: a
batch returns one vector per text on the compatible endpoint, `dimensions` is
accepted and 768 come back, no token usage is reported, and three related pairs
scored above three unrelated ones.

Tried in the app by the owner, locally, with `gemini-embedding-2` and
`gemini-3.5-flash-lite`: two short notes were indexed, the question they answer
was answered with a citation, and an unrelated one got "Not found in your
notes."

Not verified:

- Free-tier limits and cost of embedding requests, and whether the prefixes
  improve results.
- Retrieval and citation quality beyond that two-note try.
- OpenAI's embedding models.
