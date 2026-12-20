# D1 Social Migration Plan

## Status

Preview validation and Production inventory artifact. This plan does not deploy a Worker, merge a pull request, or move user data.

**Verification snapshot (2026-12-20):** A fresh read-only count of all 17 Production application tables (legacy generic tables and `vc_*`) returned zero rows. Cloudflare listed exactly three Durable Object namespaces in the account: Production `GameRoom`, Preview `GameRoom`, and Preview `SocialHub`. All five versions in the Production Worker's deployment history were inspected; none had a `SocialHub` class or D1 binding. The latest Production version has an `OWNER_SETUP_SECRET` secret binding, whose value was not read. These findings indicate that no Production SocialHub Durable Object source was deployed in the current account, so there is no such source to export from this account. They cannot rule out data in an unrelated external service or another Cloudflare account.

The Production D1 `vc_*` schema is present but empty at the time of verification. Preview end-to-end tests, including owner/admin and multiplayer WebSocket flow, passed. Preview smoke cleanup left all 10 social tables empty and removed the temporary owner secret. Production release and PR merge require separate explicit approval.

## Current architecture

- The browser currently calls `/api/social/*` for registration, login, account lookup, groups, messages, direct messages, wallet operations, and administration.
- The Production Worker currently deployed in Cloudflare has only the `GameRoom` Durable Object binding and no D1 binding. The release configuration in this branch adds the D1 binding and sets `D1_SOCIAL_ENABLED=true`; deploying that configuration will switch `/api/social/*` to D1.
- The current account has no Production `SocialHub` Durable Object namespace. The `SocialHub` class and namespace exist only in Preview.
- The D1 auth module exposes `/api/auth/*` and stores users, sessions, and wallet ledger entries in D1.
- The D1 auth cookie (`vc_d1_session`) and legacy Durable Object cookie (`vc_session`) are different authentication systems.
- SocialHub performs synchronous SQLite transactions. D1 calls are asynchronous and must not be hidden behind a superficial cookie adapter.

## Migration decision and invariants

The current-account evidence shows no Production SocialHub namespace and zero rows in all checked Production D1 application tables. Therefore, a SocialHub-to-D1 import is not indicated for the current account. Before release, recheck counts and confirm that no external/other-account source is in scope.

1. Never create two independent balances for one user. D1 wallet ledger becomes the sole balance authority before social writes are switched.
2. Preserve stable user IDs wherever possible if a source is later discovered.
3. Never copy plaintext passwords or session tokens. Password hashes and salts may be migrated only after confirming algorithms and encoding; otherwise require a safe password reset.
4. Keep role, ban, status, timestamps, and wallet history consistent if source data is later discovered.
5. Any future migration batch must be idempotent, resumable, and verifiable with source/target counts and checksums.
6. Do not remove or mutate any legacy source data during initial migration. Keep a rollback window.
7. Do not cut over the browser until parity tests cover every existing route and authorization rule.

## Completed validation

- Preview registration, login, sessions, groups, wallet debit, membership, group chat, direct messages, and conversation listing passed.
- Preview owner bootstrap, admin overview, admin user listing, ban/unban, role assignment, and announcement publish/read passed.
- Preview room creation, two-player WebSocket join, game start, alternating moves, and win detection passed.
- Preview test rows were cleaned up; all 10 social tables returned zero rows.
- The temporary Preview `OWNER_SETUP_SECRET` was deleted and its absence verified.
- CI and Preview deployment workflows passed on commit `0db33b5e99b750b5774ecba36f02212b9c4d1fa1`.

## Remaining release gates

1. Produce and validate a readable Production D1 backup/export; the previous R2 attempt is not a verified backup.
2. Recheck Production application-table counts immediately before release.
3. Complete the remaining route/authorization parity review and schema/foreign-key checks.
4. Confirm the exact release config, Worker secret binding, and rollback target.
5. Production deployment and PR merge require separate explicit approval.

## Rollback

Do not roll back by deleting D1 tables or data. Use the last known-good Worker version/deployment and verify its actual bindings before routing traffic back. The currently deployed Production Worker has no D1 binding; the cutover config does. Preserve the `vc_*` tables for investigation.


## Follow-up verification (2026-12-20)

- The supplied Production D1 SQL export was executed in an isolated in-memory SQLite database. It created all 17 application tables and 15 explicit indexes; `PRAGMA integrity_check` returned `ok`; `PRAGMA foreign_key_check` returned no rows. All 17 application tables were empty, matching the earlier read-only Production row-count snapshot. This validates the supplied SQL structure, not the download provenance or a restore into Production.
- Compared the D1 handler and browser client against the legacy social API contract. All browser-used social endpoints have corresponding D1 handlers: registration/login/logout/challenge, owner status/bootstrap, profile, admin overview/users/ban/unban/role/announcements, groups/create/detail/join/group messages, people search, DM conversations, and direct-message history/send. The D1 schema also includes the separate password-verifier table from migration 0003.
- No Production deployment, data mutation, PR merge, or release was performed during these checks.
