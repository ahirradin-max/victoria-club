# D1 Importer — Preview-only operator tooling

## Safety boundary
- The importer is a library module, not an HTTP endpoint and not mounted by the Worker router.
- It accepts only the eight fixed legacy SocialHub tables; table and column identifiers are never caller-controlled SQL.
- Each page is limited to 25 rows and validated against a fixed schema before any write.
- It uses prepared statements and a primary-key-specific `ON CONFLICT(... ) DO NOTHING`; unrelated unique/FK/check violations abort the D1 batch instead of being silently ignored. It never updates or deletes existing D1 rows.
- After each batch, every row is read back and compared field-by-field. A conflicting existing primary key aborts the import.
- It preserves explicit integer IDs, wallet ledger references, original client password salts, and stable user IDs. Legacy PBKDF2-SHA256/310,000 credentials are wrapped in a deterministic second PBKDF2-SHA256/100,000 verifier for the Worker; the raw legacy derived key is not stored. It does not import sessions or plaintext passwords.
- The module does not read Production. The legacy export source must be separately authorized and supplied by an operator.

## Required import order
`users → groups → memberships → messages → wallet_ledger → admin_audit → announcements → direct_messages`.

## Operational rules
1. Run only against the isolated Preview D1 database.
2. Export and retain a read-only source manifest (counts and checksums) before import.
3. Import one bounded page at a time; persist the returned cursor outside this module.
4. Retry only with the same source page. Identical records are accepted; conflicting records stop the process.
5. Verify per-table counts, stable IDs, foreign-key relationships, and each wallet balance before any cutover.
6. Legacy wallets began with an implicit 500-coin default; the legacy service did not record an opening ledger row. Reconcile each migrated user with `coins = 500 + SUM(legacy wallet_ledger.delta)` (not with the raw ledger sum). The legacy service currently records group-creation debits in that ledger; do not insert another opening 500-coin credit or overwrite the copied `coins` value.
7. Keep this legacy reconciliation baseline for migrated accounts as new D1 ledger deltas are appended. Newly registered D1 accounts are different: they have an explicit `initial_balance` +500 ledger row, so their balance equals the ledger sum.
8. Do not deploy this tooling to Production or use it for Production data without a separate explicit approval.

## Result
Each call returns `received`, `inserted`, and `alreadyPresent`. This is a page-level report, not a complete migration certificate.

## Password compatibility

- Browser registration and login derive the original PBKDF2-SHA256 key with 310,000 iterations, matching the legacy credential format.
- Cloudflare Workers limits PBKDF2 WebCrypto derivation to 100,000 iterations. The Worker therefore applies a second PBKDF2-SHA256/100,000 layer using a per-user server salt.
- D1 stores only the wrapped verifier in `vc_users.password_hash` and `vc_password_verifiers`; it does not store the client-derived key or plaintext password.
- The importer deterministically creates the same wrapped verifier on retries, preserving existing users' ability to authenticate without weakening the legacy client-side work factor.
- The `vc_password_verifiers` table must exist before importing users. Preview schema: `migrations/0003_password_verifiers.sql`.
