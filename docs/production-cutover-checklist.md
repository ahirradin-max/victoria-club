# Production D1 Social cutover checklist

This document describes a staged cutover. Editing this checklist or Wrangler config does **not** deploy a Worker or move data.

## Verified state (2026-12-20)

- Production Worker config in this branch binds D1 database `victoria-club-db` and sets `D1_SOCIAL_ENABLED=true`. A deployment of this config will route `/api/social/*` to the D1 router. The currently deployed Production Worker is still the older version and does not have a D1 binding.
- Production D1 contains the additive `vc_*` Social schema. A fresh read-only count of all 17 application tables (legacy generic tables plus `vc_*`) returned zero rows in every table.
- Cloudflare's Durable Object namespace inventory returned exactly three namespaces: Production `GameRoom`, Preview `GameRoom`, and Preview `SocialHub`. There is no Production `SocialHub` namespace in the current account.
- All five versions in the Production Worker's deployment history were inspected. None declared a `SocialHub` class or a D1 binding; each declared only the `GameRoom` class. This corroborates that the current account has no deployed Production SocialHub Durable Object source to export.
- The latest Production Worker version has the `OWNER_SETUP_SECRET` secret binding configured. Its value was not retrieved or exposed.
- Preview's 10 `vc_*` tables were verified empty after smoke-test cleanup.
- The earlier R2 backup attempt was not verified as a complete, readable data backup; the download returned `SignatureDoesNotMatch`. Do not describe that artifact as a verified data backup.
- Evidence above is scoped to the current Cloudflare account and visible Worker deployment history. It cannot rule out data in an unrelated external service or a different Cloudflare account.

## Release blockers

- Complete and retain a readable backup/export of Production D1, even though all 17 application tables currently contain zero rows; verify the artifact is readable and record its metadata.
- Confirm the final Production route-parity and Preview end-to-end checks below.
- Recheck Production table counts immediately before release to detect any intervening writes.
- Production deployment and PR merge remain gated on explicit release approval.

## Required order

1. Preserve a readable backup/export of Production D1 and retain its manifest. Verify the file is readable; record the zero-row inventory alongside it.
2. Record the current-account Durable Object namespace inventory and Production Worker version/binding inspection as evidence that no Production SocialHub namespace was deployed here.
3. Confirm additive migrations `0002_victoria_social_compat.sql` and `0003_password_verifiers.sql` are applied to `victoria-club-db`. They create `vc_*` tables and indexes; they do not replace legacy generic tables.
4. Verify expected tables/indexes and run available schema and foreign-key checks.
5. Confirm the existing Production Worker secret binding `OWNER_SETUP_SECRET` remains configured. Do not retrieve or print its value.
6. Confirm the D1 binding and `D1_SOCIAL_ENABLED=true` in the exact release configuration. Note that this branch config is a cutover config; the currently deployed Production Worker does not yet have the D1 binding.
7. Recheck all Production application-table counts and complete Preview regression tests.
8. Only after backup, reconciliation, parity checks, and explicit release approval, deploy the Worker.
9. Verify `/health`, `/api/db/health`, registration, login, session invalidation, groups, wallet accounting, private-group authorization, direct messages, moderation, and owner bootstrap.
10. Keep the existing Worker version and all D1 tables intact during the rollback window; retire anything only by a separate decision.

## Preview smoke-test hygiene

The Preview workflow creates run-scoped test accounts, exercises direct messaging, moderation, owner bootstrap, and two-player game flow, then removes test data in a finally-safe cleanup flow. It also deletes its temporary Owner setup secret and verifies that the secret is absent afterward. The cleanup route and flag are Preview-only; Production does not enable them.

## Rollback

Do not roll back by deleting D1 tables or data. Use the last known-good Worker version/deployment and verify its actual bindings before routing traffic back. The currently deployed Production Worker has only the `GameRoom` Durable Object binding and no D1 binding. Preserve `vc_*` tables for investigation.
