# D1 Social Migration Plan

## Status

Preview-only planning artifact. This plan does not deploy a Worker, merge a pull request, or move user data.

**Verification snapshot (2026-12-20):** Read-only counts returned zero rows for the checked legacy and vc_* tables in Production D1, and zero rows for Preview's vc_* tables. This does not establish whether the legacy SocialHub Durable Object contains records. The current PR provides a page-sized importer, not a SocialHub export mechanism. Source export and a complete readable backup remain prerequisites; Production release/merge requires separate explicit approval.

## Current architecture

- The browser currently calls /api/social/* for registration, login, account lookup, groups, messages, direct messages, wallet operations, and administration.
- Historically, /api/social/* was routed to the SocialHub Durable Object, whose SQLite storage owns social records. The Production config now sets D1_SOCIAL_ENABLED=true, so the configured Worker will route these requests to D1 when deployed; the legacy DO binding is not retained in Production config.
- The D1 auth module exposes /api/auth/* and stores users, sessions, and wallet ledger entries in D1.
- The D1 auth cookie (vc_d1_session) and legacy Durable Object cookie (vc_session) are different authentication systems.
- SocialHub performs synchronous SQLite transactions. D1 calls are asynchronous and must not be hidden behind a superficial cookie adapter.

## Non-negotiable migration invariants

1. Never create two independent balances for one user. D1 wallet ledger becomes the sole balance authority before social writes are switched.
2. Preserve stable user IDs wherever possible so group ownership, memberships, messages, direct messages, announcements, and audit records retain their references.
3. Never copy plaintext passwords or session tokens. Password hashes and salts may be migrated only after confirming algorithms and encoding; otherwise require a safe password reset.
4. Keep role, ban, status, timestamps, and wallet history consistent. Owner privileges must never be inferred from a client-supplied field.
5. Every migration batch must be idempotent, resumable, and verifiable with source/target counts and checksums.
6. Do not remove or mutate legacy Durable Object data during the initial migration. Keep a rollback window.
7. Do not cut over the browser until parity tests cover every existing route and authorization rule.

## Proposed phases

### Phase 0 — inventory and compatibility contract
- Freeze the route list and request/response shapes used by public/social.js.
- Document table schemas, uniqueness rules, indexes, rate limits, role hierarchy, and wallet transaction behavior.
- Add fixture-based tests for legacy behavior and D1 schema constraints.

### Phase 1 — D1 social service in parallel
- Implement a new D1-backed social module without changing the existing /api/social route.
- Use prepared statements for every query and D1 batch transactions for coupled writes.
- Implement account lookup, groups, memberships, group messages, direct messages, announcements, moderation, audit logging, and wallet ledger operations.
- Keep the existing SocialHub as the active implementation while the D1 module is tested independently.

### Phase 2 — migration tooling
- Add an authorized, read-only, one-time export from the legacy Durable Object (or document verified emptiness) with bounded pages, stable cursors, counts, and checksums.
- Import only from a separately verified export into isolated Preview D1, in dependency order: users, groups, memberships, messages, wallet ledger, audit records, announcements, direct messages.
- Record a migration manifest with source counts, imported counts, checksums, timestamps, and completion state.
- Make duplicate retries safe with stable IDs and unique migration keys.
- The current src/d1-import.js is import-only; it does not fetch/export SocialHub data.

### Phase 3 — verification and shadow reads
- Compare per-table counts and deterministic checksums.
- Verify every foreign-key-like relationship and each user's computed balance against the ledger.
- Compare representative API responses from both implementations.
- Run D1 reads in shadow mode while a source remains authoritative; do not duplicate writes.

### Phase 4 — controlled Preview cutover
- Enable the D1 social API only in the dedicated Preview Worker.
- Use one session authority (vc_d1_session) for both auth and social routes.
- Run end-to-end tests for registration, login, logout, group creation cost, membership, chat, DMs, moderation, owner bootstrap, and announcements.
- Keep a reversible routing switch until the rollback window closes.

### Phase 5 — production decision (separate approval required)
- Prepare a verified backup, migration report, rollback procedure, and downtime/consistency plan.
- Production migration, deployment, or PR merge requires explicit approval and is outside this Preview work.

## First implementation boundary

Do not modify the frontend or make SocialHub accept D1 sessions until the D1 service can provide the complete existing route contract and wallet authority is unambiguous. Do not deploy Production based only on zero D1 row counts; establish whether the legacy Durable Object source is empty and validate the backup first.
