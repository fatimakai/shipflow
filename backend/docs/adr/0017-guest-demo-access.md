# ADR 0017: Read-only guest access to the public demo

## Status

Accepted on 2026-12-21. Applies to the `public-demo` profile only.

## Context

A reviewer who opens the public demo must sign in with Google or GitHub before
seeing anything. Many will not, so they never see the product. The demo needs a
way in that shows the real application, cannot change anything and cannot cost
money, on a free Render instance and a free Neon database that has already hit
its quota once.

## Decision

- **Opt-in, off by default.** Guest access exists only when
  `DEPLOYMENT_PROFILE=public-demo` **and** `DEMO_GUEST_ENABLED=true`. Otherwise
  `GET` and `POST /auth/guest` answer `404`, and a signed guest token is
  rejected with `401`. `render.yaml` does not set the flag, so enabling it is a
  deliberate dashboard change, and unsetting it is the kill switch.
- **Identity without a migration.** A seeded user `guest@demo.shipflow.invalid`
  (reserved `.invalid` domain) has no password and no OAuth link, so it cannot
  sign in any other way. It is a `VIEWER` of the demo organization. The access
  token carries `guest: true`; the guard also requires the user's email to equal
  `DEMO_GUEST_EMAIL`. The Viewer role itself is unchanged.
- **Capabilities are an explicit list, not the role.** For a guest the
  capability set is `GUEST_CAPABILITIES`: `organization:read`,
  `membership:read`, `notification:read`, `billing:read`. A test pins the set to
  that literal list, so adding a capability to Viewer cannot widen guests.
- **Deny by default.** Every controller route carries `@GuestAccess('allow' |
'deny' | 'public')`. A route with no mark is denied for guests at runtime, and
  the route-matrix test fails until it is classified. Eight read routes are
  allowed: `GET /auth/me`, `GET /organizations`, `GET /organizations/:id`,
  `.../members`, `.../billing`, `GET /notifications`,
  `/notifications/unread-count` and `/notifications/preferences`. The guard
  refuses everything else with `403` before any database lookup. The matrix
  test also requires allowed routes to be `GET`, to need only guest
  capabilities and not to be audited.
- **Session endpoint.** `POST /auth/guest` returns one access token of
  `DEMO_GUEST_TOKEN_TTL_SECONDS` (default 1800, 60 to 3600). There is no refresh
  token, no cookie, no `Session` row, no 2FA and no `lastLoginAt` write. It is
  throttled to 10 per minute per client address and counted against
  `DEMO_GUEST_DAILY_SESSION_LIMIT` (default 300 per UTC day, `429` once spent).
  A request with `Sec-Fetch-Site: cross-site` is refused with `403`.
  `GET /auth/guest` is a cheap availability probe so the sign-in page only shows
  the button when guests are possible.
- **The daily cap lives in memory.** It resets when the service restarts or
  redeploys, and is per instance. That is acceptable for a one-instance demo and
  means the cap bounds a quiet day, not a determined attacker; the per-minute
  throttle and the short token lifetime are the other brakes.
- **Auditing.** A denied request that carries a verified guest token is not
  written to the audit log, because a reviewer clicking around would otherwise
  turn every probe into a database write. Invalid, expired, forged or
  wrong-user tokens are still audited exactly as before. The guest does not
  read the audit log, and no audit events are seeded: that page and route are
  out of scope here.
- **Seeded demo workspace.** At application start, and only when guest access
  is available, `DemoSeedService` creates the guest, five fictional members on
  `*.demo.shipflow.invalid`, the `demo-workspace` organization, memberships, a
  Pro annual subscription row with fake `sub_demo_seed_...` and
  `cus_demo_seed_...` ids, a notification preference and four notifications.
  It reads first and writes nothing on a normal restart. Every insert is
  `createMany({ skipDuplicates: true })` (`ON CONFLICT DO NOTHING`) against an
  existing unique key, so instances starting together cannot duplicate rows. It
  runs once at boot, never on a timer, and a failure is logged without
  stopping the application. Billing reads come from these stored rows only;
  only checkout and portal calls reach Stripe, and those are guest-denied.
- **Frontend.** The sign-in page shows "View as guest" when the probe succeeds.
  The token is kept in memory only; the tab stores a `guestMode` flag in
  `sessionStorage` so a reload requests a fresh guest token. When a guest token
  expires, or a reload cannot start a new session, the user sees "Your guest
  session has ended" with a "Start again" button; nothing retries on its own.
  Guests see a read-only banner and no Settings or Profile links, and signing
  out makes no server call.

## Consequences

- A visitor costs no database writes: no session, audit or login rows. Each
  request still does one user lookup, and organization routes one membership
  lookup. The seed does about 30 inserts on first start and a few reads after.
  Whether this keeps the free Neon quota safe depends on compute time, which is
  UNVERIFIED and not measured here.
- The per-IP throttle depends on `HTTP_TRUST_PROXY_HOPS` and on what address
  Render sees. Behind the Pages Function, which strips forwarding headers,
  visitors may share one bucket (see `docs/deployment.md`).
- The guest user and organization are ordinary rows. Deleting them means the
  next start recreates them; the guest cannot delete them.
- Adding a controller route without `@GuestAccess` fails the matrix test. Adding
  a new capability does not reach guests unless it is added to the explicit set
  in the same change.

## Alternatives considered

- **A `GUEST` role in the database.** Cleaner in theory, but it needs a
  migration and touches every role check. A token claim plus a fixed capability
  set gives the same guarantee with less surface.
- **A guest refresh cookie.** Rejected: a cookie that renews itself makes the
  session unbounded. A fixed 30-minute token is the point.
- **Persisting guest sessions for analytics.** Rejected for the database-write
  budget; the issue log line `guest.session.issued` is enough.
