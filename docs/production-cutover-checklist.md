# Production D1 Social cutover checklist

This document describes a staged cutover. Updating this file or the Wrangler config does **not** deploy anything or modify Production D1.

## Current safety boundary

- Production Worker config now declares the D1 Social router with `D1_SOCIAL_ENABLED=true`.
- Production config retains only the existing `GameRoom` Durable Object binding/migration. It does not create a new `SocialHub` Durable Object namespace.
- The Production D1 database currently has the legacy generic tables. The `vc_*` Social schema is not present until the additive SQL migrations are applied.
- **Do not deploy the Worker until the D1 migrations and secrets below are verified.** A deploy before schema preparation would route Social requests to tables that do not yet exist.
- Existing legacy tables are preserved; never drop, rename, or truncate them as part of this cutover.

## Required order

1. Capture and retain a read-only backup/export of Production D1. Confirm the backup can be read before proceeding.
2. Review the Production database counts and confirm the intended cutover scope.
3. Apply the additive schema in `migrations/0002_victoria_social_compat.sql` and `migrations/0003_password_verifiers.sql` to `victoria-club-db`. These create `vc_*` tables and indexes; they do not replace the legacy generic tables.
4. Verify all expected `vc_*` tables and indexes exist, then run schema and foreign-key checks.
5. Set the Worker secret `OWNER_SETUP_SECRET` to a randomly generated value of at least 32 characters using `wrangler secret put OWNER_SETUP_SECRET --config wrangler.jsonc`. Do not commit the value or print it in logs. The owner bootstrap endpoint remains unavailable until this is set.
6. Confirm the D1 binding points to `victoria-club-db` and `D1_SOCIAL_ENABLED` is true in the exact release configuration.
7. Only after explicit release approval, deploy the Worker.
8. Verify `/health`, `/api/db/health`, registration, login, session invalidation, groups, wallet accounting, private-group authorization, direct messages, moderation, and owner bootstrap.
9. Keep the legacy schema intact until post-cutover verification and a separate retirement decision.

## Preview smoke-test hygiene

The Preview workflow now creates two run-scoped test accounts, exercises direct messaging, and cleans them in a `finally` block through a Preview-only authenticated route. The route is disabled in Production and each authenticated `vcsmoke<run-id>` or `vcpeer<run-id>` account can delete only its own account and dependent test rows. The route never accepts another account's identifier.

## Rollback

Do not roll back by deleting D1 tables or data. If a release must be reverted, use the last known-good Worker version/deployment and verify its actual bindings before routing traffic back. The current Production configuration intentionally does not create a SocialHub Durable Object binding, so do not assume a legacy DO fallback exists. Preserve the `vc_*` tables and all imported data for investigation.
