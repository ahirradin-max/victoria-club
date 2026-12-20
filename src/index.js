import { DurableObject } from "cloudflare:workers";
import { SocialHub } from "./social.js";
import { handleD1Auth } from "./d1-auth.js";
import { handleD1Social } from "./d1-social.js";

export { SocialHub };

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const WIN_LINES = [[0,1,2],[3,4,5],[6,7,8],[0,4,8],[2,4,6],[0,3,6],[1,4,7],[2,5,8]];
const ROOM_KEY = "room";

function cleanName(value) {
  return typeof value === "string"
    ? value.trim().replace(/[<>\u0000-\u001f]/g, "").slice(0, 18)
    : "";
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function publicRoom(room) {
  return {
    code: room.code,
    game: room.game,
    status: room.status,
    hostId: room.hostId,
    players: room.players.map((player, index) => ({
      id: player.id,
      name: player.name,
      avatar: index === 0 ? "♛" : "✦",
      connected: player.connected,
      symbol: index === 0 ? "X" : "O"
    })),
    board: room.board,
    turn: room.turn,
    winner: room.winner,
    draw: room.draw
  };
}

function serveStatic(request, env) {
  return env.ASSETS.fetch(request);
}

function safeSend(socket, payload) {
  try {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
  } catch {
    // A disconnected client must not interrupt room state updates.
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/api/auth/")) {
      const authPath = path.slice("/api/auth".length) || "/";
      const response = await handleD1Auth(request, env, authPath);
      if (response) return response;
    }

    if (path.startsWith("/api/social/")) {
      if (env.D1_SOCIAL_ENABLED === "true") {
        const socialPath = path.slice("/api/social".length) || "/";
        return handleD1Social(request, env, socialPath);
      }
      const stub = env.SOCIAL.idFromName("global-social-hub");
      const target = new URL(request.url);
      target.pathname = path.slice("/api/social".length) || "/";
      return env.SOCIAL.get(stub).fetch(new Request(target, request));
    }

    if (path === "/health") {
      return json({ status: "ok", service: "victoria-club", platform: "cloudflare-workers" });
    }

    if (path === "/api/db/health" && request.method === "GET") {
      if (!env.DB) return json({ status: "unavailable", database: "d1" }, 503);
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        return json({ status: "ok", database: "d1", binding: "DB" });
      } catch {
        return json({ status: "unavailable", database: "d1" }, 503);
      }
    }

    if (path === "/api/rooms" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "درخواست نامعتبر است." }, 400); }
      const name = cleanName(body?.name);
      const playerId = typeof body?.playerId === "string" ? body.playerId.slice(0, 80) : "";
      if (!name || !playerId) return json({ error: "نام و شناسه بازیکن الزامی است." }, 400);

      for (let attempt = 0; attempt < 8; attempt++) {
        const code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.getRandomValues(new Uint8Array(1))[0] % CODE_CHARS.length]).join("");
        const id = env.ROOMS.idFromName(code);
        const stub = env.ROOMS.get(id);
        const response = await stub.fetch("https://room.internal/create", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, name, playerId })
        });
        if (response.status === 201) return json(await response.json(), 201);
        if (response.status !== 409) return json({ error: "ساخت میز با مشکل روبه‌رو شد." }, 500);
      }
      return json({ error: "ساخت کد میز ممکن نشد؛ دوباره تلاش کن." }, 503);
    }

    const roomMatch = path.match(/^\/api\/room\/([A-Z0-9]{6})$/i);
    if (roomMatch && request.method === "GET") {
      const code = roomMatch[1].toUpperCase();
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch("https://room.internal/info");
    }

    const wsMatch = path.match(/^\/ws\/([A-Z0-9]{6})$/i);
    if (wsMatch) {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: "اتصال WebSocket لازم است." }, 426);
      }
      const code = wsMatch[1].toUpperCase();
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const target = new URL(request.url);
      target.pathname = "/ws";
      return stub.fetch(new Request(target, request));
    }

    return serveStatic(request, env);
  }
};

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async getRoom() {
    return await this.ctx.storage.get(ROOM_KEY);
  }

  async saveRoom(room) {
    room.lastActivity = Date.now();
    await this.ctx.storage.put(ROOM_KEY, room);
  }

  broadcast(room) {
    const message = { type: "event", event: "room:update", room: publicRoom(room) };
    for (const socket of this.ctx.getWebSockets()) safeSend(socket, message);
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/create" && request.method === "POST") {
      const existing = await this.getRoom();
      if (existing) return json({ error: "کد تکراری است." }, 409);
      const body = await request.json();
      const name = cleanName(body?.name);
      const playerId = typeof body?.playerId === "string" ? body.playerId.slice(0, 80) : "";
      if (!name || !playerId) return json({ error: "اطلاعات بازیکن نامعتبر است." }, 400);

      const room = {
        code: body.code,
        game: "tictactoe",
        status: "waiting",
        hostId: playerId,
        players: [{ id: playerId, name, connected: false }],
        board: Array(9).fill(null),
        turn: null,
        winner: null,
        draw: false,
        lastActivity: Date.now()
      };
      await this.saveRoom(room);
      return json({ code: room.code, room: publicRoom(room) }, 201);
    }

    if (url.pathname === "/info") {
      const room = await this.getRoom();
      if (!room) return json({ error: "اتاق پیدا نشد." }, 404);
      return json({
        code: room.code,
        game: room.game,
        status: room.status,
        players: room.players.length,
        maxPlayers: 2
      });
    }

    if (url.pathname === "/ws") return this.connect(request);
    return json({ error: "مسیر پیدا نشد." }, 404);
  }

  async connect(request) {
    const url = new URL(request.url);
    const name = cleanName(url.searchParams.get("name"));
    const playerId = (url.searchParams.get("playerId") || "").slice(0, 80);
    if (!name || !playerId) return json({ error: "نام یا شناسه بازیکن نامعتبر است." }, 400);

    const room = await this.getRoom();
    if (!room) return json({ error: "میزی با این کد پیدا نشد." }, 404);

    let player = room.players.find(item => item.id === playerId);
    if (player) {
      player.name = name;
      player.connected = true;
    } else {
      if (room.status !== "waiting") return json({ error: "این بازی شروع شده است." }, 409);
      if (room.players.length >= 2) return json({ error: "ظرفیت میز تکمیل است." }, 409);
      if (room.players.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        return json({ error: "این نام قبلاً انتخاب شده است." }, 409);
      }
      player = { id: playerId, name, connected: true };
      room.players.push(player);
      if (!room.players.some(item => item.id === room.hostId && item.connected)) {
        room.hostId = playerId;
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ playerId });
    await this.saveRoom(room);

    safeSend(server, { type: "ready", room: publicRoom(room) });
    this.broadcast(room);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, rawMessage) {
    let message;
    try { message = JSON.parse(rawMessage); } catch {
      safeSend(socket, { type: "error", error: "پیام نامعتبر است." });
      return;
    }
    const attachment = socket.deserializeAttachment();
    const playerId = attachment?.playerId;
    if (!playerId) return;

    const room = await this.getRoom();
    if (!room) {
      safeSend(socket, { type: "error", error: "این میز دیگر وجود ندارد." });
      return;
    }

    const ack = (data) => safeSend(socket, {
      type: "ack",
      requestId: message.requestId,
      ...data
    });
    const isHost = room.hostId === playerId;
    const playerIndex = room.players.findIndex(player => player.id === playerId);
    if (playerIndex < 0) return ack({ error: "بازیکن این میز نیست." });

    switch (message.event) {
      case "game:start":
      case "game:rematch": {
        if (!isHost) return ack({ error: "فقط میزبان می‌تواند بازی را شروع کند." });
        if (room.players.length !== 2 || room.players.some(player => !player.connected)) {
          return ack({ error: "برای شروع، هر دو بازیکن باید حاضر باشند." });
        }
        room.status = "playing";
        room.board = Array(9).fill(null);
        room.turn = room.players[0].id;
        room.winner = null;
        room.draw = false;
        await this.saveRoom(room);
        this.broadcast(room);
        return ack({ ok: true });
      }

      case "game:move": {
        if (room.status !== "playing") return ack({ error: "بازی در حال اجرا نیست." });
        const index = Number(message.payload?.index);
        if (!Number.isInteger(index) || index < 0 || index > 8) return ack({ error: "حرکت نامعتبر است." });
        if (room.turn !== playerId) return ack({ error: "هنوز نوبت تو نیست." });
        if (room.board[index] !== null) return ack({ error: "این خانه قبلاً انتخاب شده." });

        room.board[index] = playerIndex === 0 ? "X" : "O";
        const line = WIN_LINES.find(([a, b, c]) =>
          room.board[a] && room.board[a] === room.board[b] && room.board[b] === room.board[c]
        );
        if (line) {
          room.status = "finished";
          room.winner = playerId;
        } else if (room.board.every(Boolean)) {
          room.status = "finished";
          room.draw = true;
        } else {
          room.turn = room.players.find(player => player.id !== playerId)?.id || null;
        }
        await this.saveRoom(room);
        this.broadcast(room);
        return ack({ ok: true });
      }

      case "room:leave": {
        const player = room.players.find(item => item.id === playerId);
        if (player) player.connected = false;
        if (room.hostId === playerId) {
          room.hostId = room.players.find(item => item.connected)?.id || room.hostId;
        }
        await this.saveRoom(room);
        this.broadcast(room);
        ack({ ok: true });
        try { socket.close(1000, "Left room"); } catch {}
        return;
      }

      default:
        return ack({ error: "درخواست ناشناخته است." });
    }
  }

  async webSocketClose(socket) {
    await this.handleDisconnect(socket);
  }

  async webSocketError(socket) {
    await this.handleDisconnect(socket);
  }

  async handleDisconnect(socket) {
    const attachment = socket.deserializeAttachment();
    const playerId = attachment?.playerId;
    if (!playerId) return;
    const stillConnected = this.ctx.getWebSockets().some(other => {
      if (other === socket) return false;
      return other.deserializeAttachment()?.playerId === playerId;
    });
    if (stillConnected) return;

    const room = await this.getRoom();
    if (!room) return;
    const player = room.players.find(item => item.id === playerId);
    if (player) player.connected = false;
    if (room.hostId === playerId) {
      room.hostId = room.players.find(item => item.connected)?.id || room.hostId;
    }
    await this.saveRoom(room);
    this.broadcast(room);
    if (room.players.every(item => !item.connected)) {
      await this.ctx.storage.setAlarm(Date.now() + 30 * 60 * 1000);
    }
  }

  async alarm() {
    const room = await this.getRoom();
    if (!room) return;
    if (room.players.every(item => !item.connected) && Date.now() - room.lastActivity >= 30 * 60 * 1000) {
      await this.ctx.storage.deleteAll();
    }
  }
}
