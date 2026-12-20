# Victoria Club — Social Platform Upgrade

## Goal
Evolve the current two-player Tic-Tac-Toe prototype into a Persian-first social game platform while keeping the current production Worker untouched until the new version is tested.

## Current baseline
- Cloudflare Worker + SQLite-backed Durable Objects
- One Durable Object per private Tic-Tac-Toe room
- WebSocket updates for room state
- Static frontend assets
- No real account system, persistent profiles, wallet, groups, direct messages, or moderation system yet

## Architecture decisions
1. Keep the existing `GameRoom` Durable Object responsible for individual live game rooms.
2. Add a separate `SocialHub` Durable Object for shared social data: profiles, group directory, memberships, wallets, message history, and moderation records. This avoids putting global data into a per-game room.
3. Use server-side validation for every coin debit/credit, membership change, message, role change, and game result. Never trust a balance or winner supplied by the browser.
4. Persist social records in the Durable Object's SQLite-backed storage. Add indexes/unique constraints for user IDs and group IDs.
5. Use WebSockets for live group chat and private messages; store messages before broadcasting.
6. Keep private messages accessible only to their sender and recipient; group messages only to members and authorized moderators.
7. Escape user-generated content in the UI, enforce message length/rate limits, and validate all IDs server-side.
8. Do not store plaintext passwords or credentials in source control. Owner authentication must use Cloudflare secrets and a password hash / secure verification flow. Rotate any credential previously pasted into chat before enabling owner access.

## Product rules (initial proposal)
- Group creation costs 250 coins, charged atomically only after the group is successfully created.
- Suggested win reward: 20 coins per player for a verified win, with a 5-coin participation reward for a completed draw. These are configurable and must be awarded only once per completed match.
- No coin rewards for abandoned games, repeated result submissions, or disconnected/invalid matches.
- Users can search public groups by exact group ID and optionally by name.
- Group owners can manage group membership and create game rooms for group members.
- Role hierarchy: Owner > Super Admin > Admin > Moderator > Member. Higher roles cannot be assigned by lower roles; the platform Owner cannot be demoted or removed.

## Delivery phases
### Phase 1 — Identity and social foundation
- Persistent user profiles and stable server-issued identity
- Wallet ledger and coin balance
- Group creation, unique group IDs, search, join/leave, member roles
- Public group chat with history and real-time updates
- Private one-to-one messages with history and real-time updates

### Phase 2 — Games and rewards
- Group game-room creation and member-only access
- Quiz game with server-authoritative questions, scoring, and completion
- Mafia party game with non-graphic fictional roles and server-authoritative phases
- Verified rewards, anti-duplicate payout, and match history

### Phase 3 — Owner and moderation tools
- Visible “ورود مدیریت” entry point
- Owner-only login protected by Cloudflare secrets
- User lookup, ban/unban, role management, notices, settings, statistics, and audit log
- Immutable Owner protection and server-side authorization checks

### Phase 4 — Verification and release
- Unit and integration tests for wallet invariants, permissions, membership, chat privacy, and game rewards
- Two-device WebSocket tests and mobile layout checks
- Deploy only to a separate preview/staging Worker first
- Promote to the production Worker only after the owner approves the tested build

## Security and abuse controls
- Per-user and per-IP rate limits for signup, group creation, search, and messaging
- Message length limits and basic spam throttling
- Server-side membership and role checks on every protected operation
- Atomic wallet updates with an append-only transaction ledger
- No client-supplied coin balance, role, owner flag, or match result is trusted
- Avoid collecting unnecessary personal information; profiles use display names and optional avatars
