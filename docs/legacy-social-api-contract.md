# Legacy Social API Contract

This contract is transcribed from the current Preview branch implementation in `src/social.js` and the browser client in `public/social.js`. It is a migration checklist, not a claim that the D1 replacement already exists.

All routes are currently mounted below `/api/social`. Authenticated routes require a valid legacy `vc_session` cookie.

| Route | Method | Access | Contract / important behavior |
|---|---|---|---|
| `/register` | POST | Public | Creates user, 500 opening coins, legacy signed session; username 3–20 ASCII letters/digits/underscore; password 10–128 chars. |
| `/login` | POST | Public | Verifies PBKDF2-SHA256 password and issues legacy session. |
| `/logout` | POST | Public | Clears legacy session cookie. |
| `/owner/status` | GET | Public | Returns whether owner setup secret is configured and whether an owner exists. |
| `/owner/bootstrap` | POST | Authenticated | One-time owner bootstrap, requires configured secret and no existing owner. |
| `/me` | GET | Authenticated | Current public user profile and wallet balance. |
| `/admin/overview` | GET | Admin+ | User/banned/group/message counts and recent audit events. |
| `/admin/users?q=` | GET | Moderator+ | Up to 60 users, optionally filtered by username/display name. |
| `/admin/users/:id/ban` | POST | Moderator+ | Ban a lower-ranked user; self-ban and owner/equal-or-higher targets forbidden. |
| `/admin/users/:id/unban` | POST | Moderator+ | Unban a lower-ranked user; owner/equal-or-higher targets forbidden. |
| `/admin/users/:id/role` | POST | Super Admin+ | Change a lower-ranked user's role; owner role cannot be assigned through this route. |
| `/admin/announcements` | GET | Moderator+ | Latest 30 announcements. |
| `/admin/announcements` | POST | Admin+ | Create announcement; title 3–80 chars, body 3–500 chars. |
| `/groups?q=` | GET | Authenticated | Up to 30 public groups; optional ID/name search. |
| `/groups` | POST | Authenticated | Create group and membership; costs exactly 250 coins, atomically with ledger entry. Returns 402 when balance is insufficient. |
| `/groups/:8-char-id` | GET | Authenticated | Group details and current user's membership (or null). |
| `/groups/:8-char-id/join` | POST | Authenticated | Join an existing public group; duplicate join is idempotent. |
| `/groups/:8-char-id/messages` | GET | Group member | Latest page of up to 50 group messages; supports `before` cursor. |
| `/groups/:8-char-id/messages` | POST | Group member | Create message (max 500 chars); limit 8 messages per 10 seconds per sender. |
| `/people?q=` | GET | Authenticated | Search users (or list recent users) for direct messaging. |
| `/dm/conversations` | GET | Authenticated | Up to 40 recent direct-message contacts with last message and timestamp. |
| `/dm/:user-id/messages` | GET | Authenticated | Latest page of up to 50 messages in the two-user conversation; supports `before`. |
| `/dm/:user-id/messages` | POST | Authenticated | Send direct message (max 1,000 chars); limit 8 messages per 10 seconds per sender. |

## D1 implementation requirements

- Keep the route paths and JSON field names compatible with the existing browser client.
- Normalize public user objects to the fields the UI currently consumes: `id`, `username`, `display_name` (or a consistently adapted `displayName`), `coins`, `role`, and `banned` where needed.
- Use `vc_sessions` for all authenticated social routes; do not accept the legacy cookie as a fallback after cutover.
- Use `vc_wallet_ledger` as the only balance source. Group creation must debit the balance and append its ledger row in one D1 batch, with a unique reference key to prevent duplicate charges.
- Preserve the existing role ordering: member < moderator < admin < super_admin < owner.
- Validate ownership and membership server-side on every protected route.
- Preserve pagination ordering and rate limits. Add indexes for query patterns before importing large datasets.
- The D1 service must return a deliberate 404 for unknown paths and 405 with an `Allow` header for unsupported methods.
