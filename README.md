# Victoria Club

A Persian-first, mobile-friendly online game room for friends.

## Current features

- Responsive Persian (RTL) landing page
- Private room creation with a six-character invite code
- Join an existing room by code
- Live room updates using Socket.IO
- Two-player online Tic-Tac-Toe with server-side turn and win validation
- Reconnect support for a disconnected player
- Health endpoint at `/health`

## Run locally

Requirements: Node.js 20 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000 in two browser windows or devices to test a room.

## Deployment

The repository root is the application root. Deploy as a Node.js Web Service with:

- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`

No database or environment secrets are required for the current prototype.

## Notes

Room state is currently held in memory. Active rooms are lost when the service restarts or redeploys, and a free hosting instance may sleep when idle. A persistent/shared store is needed before scaling to multiple instances or promising durable rooms.

## Project structure

- `server.js` — Express, Socket.IO and game-room logic
- `public/index.html` — landing page and room interface
- `public/style.css` — responsive visual design
- `public/app.js` — browser interactions
