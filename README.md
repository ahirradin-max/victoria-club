# Victoria Club — Cloudflare Edition

A Persian-first, mobile-friendly private game room. The application runs on **Cloudflare Workers + SQLite-backed Durable Objects** and uses native WebSockets (no Express server or Socket.IO runtime).

## Features

- Create private two-player rooms with six-character invite codes
- Join by code
- Real-time Tic-Tac-Toe over WebSockets
- Server-authoritative turn, move, win, and draw validation
- Reconnect using a stable browser player ID
- Host handoff when the host disconnects
- Durable Object storage survives Worker hibernation
- Idle empty rooms are cleaned up after 30 minutes
- Responsive Persian RTL interface

## Requirements

- Node.js 20+
- A Cloudflare account with Workers and Durable Objects enabled
- Wrangler 4

## Local development

```bash
npm install
npm run dev
```

Wrangler starts a local development server. Open the local URL it prints and test with two browser profiles or devices.

## Deploy

1. Connect this GitHub repository to Cloudflare Workers Builds, or deploy with Wrangler.
2. Run `npm install`.
3. Run `npm run deploy`.
4. The first deploy provisions the SQLite-backed Durable Object namespace from the migration in `wrangler.jsonc`.

For CLI deployment, authenticate with `npx wrangler login` before running the deploy command.

## Architecture

- `src/index.js` — Worker HTTP router and `GameRoom` Durable Object
- `public/` — static frontend assets
- `wrangler.jsonc` — assets, Durable Object binding, SQLite migration, compatibility settings

Each room code maps to one Durable Object instance. The object owns the authoritative room state and all WebSocket sessions for that room.

## Notes

- The browser stores a random player identifier in local storage to support reconnects. Clearing browser storage creates a new player identity.
- This is a lightweight prototype. Before public launch, add stronger room-join abuse protection and automated browser tests.
- No Render service or Node.js web server is required.
