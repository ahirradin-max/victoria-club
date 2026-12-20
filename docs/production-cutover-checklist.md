# Production D1 Social cutover checklist

This document records the staged cutover. The Production deployment changes Worker code/configuration only; it does not import, delete, or rewrite D1 application rows.

## Verified release state (2026-12-20)

- PR #2 was merged into `cloudflare-migration`.
- Production deployment workflow run [50655261059](https://github.com/ahirradin-max/victoria-club/actions/runs/50655261059) completed successfully.
- Active Production Worker version: `4f39bee5-d71b-4c2a-984c-48b5bb750c97` (100% rollout).
- Worker `victoria-club` is live at https://victoria-club.victoria-club.workers.dev.
- The deployed Worker has the `DB` binding to Production D1 `victoria-club-db`, `D1_SOCIAL_ENABLED=true`, the existing `ROOMS` binding, and static assets.
- Post-deploy checks passed: `/health` returned the expected healthy service response and `/api/db/health` confirmed the live D1 binding.
- A fresh read-only count after deployment confirmed all 17 Production application tables still contain zero rows. No Production application rows were imported, deleted, or modified by the cutover.
- The Cloudflare polling export was downloaded and validated in isolated SQLite: all 17 expected application tables present, `PRAGMA integrity_check = ok`, no foreign-key violations. The schema-only artifact `victoria-club-production-d1-backup` (1,312 bytes) is retained in GitHub Actions for 30 days. It contains no application rows because the source tables were empty.
- Preview regression passed: 41 unit tests and 26 integration checks covering auth, groups, wallet debit, chat, DMs, admin, announcements, and two-player WebSocket game flow.
- Production `GameRoom` remains bound to the existing namespace. Wrangler's legacy migration entry was replaced with a declarative `exports` entry declaring its original SQLite storage backend; no DO data migration or namespace replacement was performed.
- The existing `OWNER_SETUP_SECRET` value was not retrieved or exposed.
- Evidence is scoped to the current Cloudflare account and visible Worker history. It cannot rule out data in an unrelated external service or a different Cloudflare account.

## Release blockers

No remaining blocker was identified for the cutover within the inspected Cloudflare account. If an external service or a different Cloudflare account contains legacy social data, that source is outside the inventory and must be reconciled separately before relying on it.

## Completed cutover sequence

1. Exported Production D1 through Cloudflare's polling export API and retained the readable SQL artifact.
2. Executed the export in isolated SQLite; verified all 17 tables, integrity, foreign keys, and zero application rows.
3. Inspected Production Durable Object namespaces and Worker deployment history; no Production `SocialHub` namespace/source was found in the current account.
4. Confirmed additive migrations `0002_victoria_social_compat.sql` and `0003_password_verifiers.sql` are already represented in Production D1; existing generic tables were preserved.
5. Kept the existing Production `OWNER_SETUP_SECRET` binding; its value was not read.
6. Confirmed the release configuration binds Production D1 and sets `D1_SOCIAL_ENABLED=true`.
7. Rechecked all 17 Production application-table counts immediately before deployment; all were zero. Preview regression passed.
8. Deployed the Worker after explicit release approval. The first attempt was safely blocked by an incorrect D1 token and a duplicate legacy DO migration declaration; both were corrected before the successful deployment.
9. Verified `/health` and `/api/db/health` after deployment. Rechecked all 17 Production table counts afterward; all remained zero.
10. Kept the existing Worker version history and all D1 tables intact.

## Preview smoke-test hygiene

The Preview workflow creates run-scoped test accounts, exercises direct messaging, moderation, owner bootstrap, and two-player game flow, then removes test data in a finally-safe cleanup flow. It also deletes its temporary Owner setup secret and verifies that the secret is absent afterward. The cleanup route and flag are Preview-only; Production does not enable them.

## Rollback

Do not roll back by deleting D1 tables or data. If needed, use the prior known-good Worker version/deployment after checking its actual bindings. Preserve the `vc_*` tables and all D1 rows for investigation; Worker code rollback does not roll back connected resource data.
