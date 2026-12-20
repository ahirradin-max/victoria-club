# D1 Social Migration Plan

## Status

**Production D1 social cutover deployed and verified (2026-12-20).** PR #2 is merged. Production Worker version `4f39bee5-d71b-4c2a-984c-48b5bb750c97` is active at 100% rollout. The Worker binds Production D1 as `DB` and sets `D1_SOCIAL_ENABLED=true`, so `/api/social/*` now routes to the D1-backed implementation.

The Production deployment workflow passed its code checks, Wrangler dry run, fresh zero-row D1 preflight, deployment, and post-deploy health checks. `/health` and `/api/db/health` returned their expected healthy responses. A post-deploy read-only count confirmed all 17 Production application tables remain empty. No Production application data was imported, deleted, or modified by the cutover.

A Cloudflare polling export was downloaded and validated in isolated SQLite: all 17 expected application tables were present, `PRAGMA integrity_check` returned `ok`, and `PRAGMA foreign_key_check` returned no rows. The schema-only SQL artifact is retained in GitHub Actions for 30 days. It contains no application rows because the source tables were empty.

The existing Production `GameRoom` namespace was preserved. The Wrangler config now declares its existing SQLite storage backend through the declarative `exports` field rather than reapplying a legacy create migration. No Durable Object namespace was renamed, deleted, or transferred.

Current-account inventory found no Production `SocialHub` namespace or persistent social rows in the inspected Production D1 tables. This cannot rule out data in an unrelated external service or a different Cloudflare account; any such source must be reconciled separately if it exists.

## Current architecture

- The browser calls `/api/social/*` for registration, login, account lookup, groups, messages, direct messages, wallet operations, and administration.
- The Production Worker routes `/api/social/*` to the D1 router because `D1_SOCIAL_ENABLED=true`.
- Production D1 `victoria-club-db` is bound as `DB`; the current 17 application tables are empty.
- The current account has no Production `SocialHub` Durable Object namespace. The `SocialHub` class and namespace exist only in Preview.
- The D1 auth module exposes `/api/auth/*` and stores users, sessions, and wallet ledger entries in D1.
- The D1 auth cookie (`vc_d1_session`) and legacy Durable Object cookie (`vc_session`) are different authentication systems.
- SocialHub performs synchronous SQLite transactions. D1 calls are asynchronous and must not be hidden behind a superficial cookie adapter.
- The existing Production `GameRoom` namespace remains bound as `ROOMS`; its original SQLite storage backend is declared through `exports`.

## Migration decision and invariants

The current-account evidence shows no Production SocialHub namespace and zero rows in all checked Production D1 application tables. Therefore, a SocialHub-to-D1 import was not indicated for the current account at cutover. If an external or other-account source is later discovered, reconcile it separately before importing any records.

1. Never create two independent balances for one user. D1 wallet ledger is the sole balance authority for new D1 social writes.
2. Preserve stable user IDs wherever possible if a source is later discovered.
3. Never copy plaintext passwords or session tokens. Password hashes and salts may be migrated only after confirming algorithms and encoding; otherwise require a safe password reset.
4. Keep role, ban, status, timestamps, and wallet history consistent if source data is later discovered.
5. Any future migration batch must be idempotent, resumable, and verifiable with source/target counts and checksums.
6. Do not remove or mutate any legacy source data during a future import. Keep a rollback window.
7. Keep the existing Production D1 schema and Worker version history intact during the rollback window.

## Completed validation

- Preview registration, login, sessions, groups, wallet debit, membership, group chat, direct messages, and conversation listing passed.
- Preview owner bootstrap, admin overview, admin user listing, ban/unban, role assignment, and announcement publish/read passed.
- Preview room creation, two-player WebSocket join, game start, alternating moves, and win detection passed.
- Preview test rows were cleaned up; all 10 Preview social tables returned zero rows.
- The temporary Preview `OWNER_SETUP_SECRET` was deleted and its absence verified.
- CI, Production dry run, and Preview deployment passed on the release branch before merge.
- Production D1 export was downloaded and validated in isolated SQLite.
- Production deployment workflow [50655261059](https://github.com/ahirradin-max/victoria-club/actions/runs/50655261059) succeeded.
- Post-deploy `/health` and `/api/db/health` checks passed.
- All 17 Production application tables were read-only counted after deployment; all remain empty.

## Remaining work

No remaining Production cutover step is pending within the inspected Cloudflare account. Any external or other-account legacy data source, if one exists, remains outside the scope of the completed inventory and must be reconciled separately.

## Rollback

Do not roll back by deleting D1 tables or data. If needed, use a known-good Worker version after checking its actual bindings. Preserve the `vc_*` tables for investigation; Worker code rollback does not roll back D1 data.
