# D1 Social Migration Plan

## Status

Preview-only planning artifact. This plan does not change production, deploy a Worker, merge a pull request, or move user data.

## Current architecture

- The browser currently calls `/api/social/*` for registration, login, account lookup, groups, messages, direct messages, wallet operations, and administration.
- `/api/social/*` is routed to the `SocialHub` Durable Object. Its SQLite storage owns the current users and all social records.
- The D1 auth module exposes `/api/auth/*` and stores users, sessions, and wallet ledger entries in D1.
- The D1 auth cookie (`vc_d1_session`) and the legacy Durable Object cookie (`vc_session`) are different authentication systems.
- SocialHub performs synchronous SQLite transactions. D1 calls are asynchronous and must not be hidden behind a superficial cookie adapter.

## Non-negotiable migration invariants

1. Never create two independent balances for one user. D1 wallet ledger becomes the sole balance authority before social writes are switched.
2. Preserve stable user IDs wherever possible so group ownership, memberships, messages, direct messages, announcements, and audit records retain their references.
3. Never copy plaintext passwords or session tokens. Password hashes and salts may be migrated only after confirming the algorithms and encoding are identical; otherwise require a safe password reset.
4. Keep role, ban, status, timestamps, and wallet history consistent. Owner privileges must never be inferred from a client-supplied field.
5. Every migration batch must be idempotent, resumable, and verifiable with source/target counts and checksums.
6. Do not remove or mutate legacy Durable Object data during the initial migration. Keep a rollback window.
7. Do not cut over the browser until parity tests cover every existing route and authorization rule.

## Proposed phases

### Phase 0 — inventory and compatibility contract
- Freeze the route list and request/response shapes used by `public/social.js`.
- Document table schemas, uniqueness rules, indexes, rate limits, role hierarchy, and wallet transaction behavior.
- Add fixture-based tests for legacy behavior and D1 schema constraints.

### Phase 1 — D1 social service in parallel
- Implement a new D1-backed social module without changing the existing `/api/social` route.
- Use prepared statements for every query and D1 batch transactions for coupled writes.
- Implement account lookup, groups, memberships, group messages, direct messages, announcements, moderation, audit logging, and wallet ledger operations.
- Keep the existing SocialHub as the active implementation while the D1 module is tested independently.

### Phase 2 — migration tooling
- Add an authenticated, one-time export from the legacy Durable Object and a protected import into D1.
- Export bounded pages with stable cursors; do not rely on one oversized response.
- Import in dependency order: users, wallet ledger, groups, memberships, messages, direct messages, announcements, audit records.
- Record a migration manifest with source counts, imported counts, checksums, timestamps, and completion state.
- Make duplicate retries safe with stable IDs and unique migration keys.

### Phase 3 — verification and shadow reads
- Compare per-table counts and deterministic checksums.
- Verify every foreign-key-like relationship and each user's computed balance against the ledger.
- Compare representative API responses from both implementations.
- Run D1 reads in shadow mode while the legacy implementation remains authoritative; do not duplicate writes.

### Phase 4 — controlled Preview cutover
- Enable the D1 social API only in the dedicated Preview Worker.
- Use one session authority (`vc_d1_session`) for both auth and social routes.
- Run end-to-end tests for registration, login, logout, group creation cost, membership, chat, DMs, moderation, owner bootstrap, and announcements.
- Keep a reversible routing switch until the rollback window closes.

### Phase 5 — production decision (separate approval required)
- Prepare a backup, migration report, rollback procedure, and downtime/consistency plan.
- Production migration, deployment, or PR merge requires explicit approval and is outside this Preview work.

## First implementation boundary

The next code change should be a standalone D1 social service and tests. Do not modify the frontend or make SocialHub accept D1 sessions until the D1 service can provide the complete existing route contract and the wallet authority is unambiguous.
