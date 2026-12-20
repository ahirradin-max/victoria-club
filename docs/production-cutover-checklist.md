# Production D1 Social cutover checklist

This document describes a staged cutover. Editing this checklist or Wrangler config does **not** deploy a Worker or move data.

## Verified state (2026-12-20)

- Production Worker config (wrangler.jsonc) binds DB to victoria-club-db and sets D1_SOCIAL_ENABLED=true. A deploy would route /api/social/* to the D1 router.
- Production D1 contains the additive vc_* Social schema, including the password-verifier table. This was verified by querying the database; the earlier statement that the schema was absent is outdated.
- Read-only row counts for the 17 legacy and vc_* tables represented in the checked schema were all zero at verification time. Preview's 10 vc_* tables were also zero. This is a point-in-time finding, not proof that the legacy SocialHub Durable Object has no records.
- Preview has the vc_* schema; legacy generic tables (users, posts, etc.) were absent there.
- The backup export previously attempted was not verified as a complete, readable data backup. The R2 download returned SignatureDoesNotMatch; the copied SQL content showed schema statements only, without verified row data.
- The legacy source of social data is the SocialHub Durable Object SQLite storage, not necessarily the generic D1 tables. The current PR includes a page-based importer, but it does not export data from SocialHub.

## Release blockers

- Obtain a supported, read-only export/manifest from the legacy SocialHub source (counts and checksums), if that source contains data.
- Produce and validate a readable backup of the actual source and target; do not treat a schema-only dump as a data backup.
- Reconcile source and target counts, stable IDs, relationships, and wallet balances. If the source is confirmed empty, record that evidence explicitly.
- Verify OWNER_SETUP_SECRET is configured without exposing its value.
- Complete route-parity and Preview end-to-end checks below.
- Production deployment and PR merge remain gated on explicit release approval.

## Required order

1. Preserve a readable, read-only backup/export of the actual data source and retain its manifest. Confirm the file is readable and includes expected rows (or document evidence that the source is empty).
2. Review source and target table counts and confirm cutover scope.
3. Confirm additive migrations 0002_victoria_social_compat.sql and 0003_password_verifiers.sql are applied to victoria-club-db. They create vc_* tables and indexes; they do not replace legacy generic tables.
4. Verify expected tables/indexes and run available schema and foreign-key checks.
5. Set Worker secret OWNER_SETUP_SECRET to a randomly generated value of at least 32 characters. Do not commit or print it. Owner bootstrap remains unavailable until configured.
6. Confirm the D1 binding and D1_SOCIAL_ENABLED=true in the exact release configuration.
7. Only after backup, data reconciliation, parity checks, and explicit release approval, deploy the Worker.
8. Verify /health, /api/db/health, registration, login, session invalidation, groups, wallet accounting, private-group authorization, direct messages, moderation, and owner bootstrap.
9. Keep legacy source/schema intact during the rollback window; retire only by a separate decision.

## Preview smoke-test hygiene

The Preview workflow creates run-scoped test accounts, exercises direct messaging, and cleans them in a finally block through a Preview-only authenticated route. The route is disabled in Production and each authenticated smoke account can delete only itself and dependent test rows.

## Rollback

Do not roll back by deleting D1 tables or data. Use the last known-good Worker version/deployment and verify its actual bindings before routing traffic back. The current Production configuration intentionally does not create a SocialHub Durable Object binding, so do not assume a legacy DO fallback exists. Preserve vc_* tables and imported data for investigation.
