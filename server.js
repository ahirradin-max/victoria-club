'use strict';

const express = require('express');
const http = require('node:http');
const { randomInt } = require('node:crypto');
const path = require('node:path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingTimeout: 20000, pingInterval: 10000 });

app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WIN_LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(value) {
  return typeof value === 'string' ? value.trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, 18) : '';
}

function publicRoom(room) {
  return {
    code: room.code,
    game: room.game,
    status: room.status,
    hostId: room.hostId,
    players: room.players.map((p, index) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      connected: p.connected,
      symbol: index === 0 ? 'X' : 'O'
    })),
    board: room.board,
    turn: room.turn,
    winner: room.winner,
    draw: room.draw
  };
}

function emitRoom(room) {
  io.to(room.code).emit('room:update', publicRoom(room));
}

function finishRoomIfEmpty(room) {
  if (room.players.every(player => !player.connected)) {
    room.lastActivity = Date.now();
  }
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'victoria-club', activeRooms: rooms.size, uptime: Math.round(process.uptime()) });
});

app.get('/api/room/:code', (req, res) => {
  const room = rooms.get(String(req.params.code).toUpperCase());
  if (!room) return res.status(404).json({ error: 'اتاق پیدا نشد.' });
  res.json({ code: room.code, game: room.game, status: room.status, players: room.players.length, maxPlayers: 2 });
});

io.on('connection', socket => {
  socket.on('room:create', (payload = {}, callback = () => {}) => {
    const name = cleanName(payload.name);
    if (!name) return callback({ error: 'یک نام معتبر وارد کن.' });

    const room = {
      code: makeCode(),
      hostId: socket.id,
      game: 'tictactoe',
      status: 'waiting',
      players: [{ id: socket.id, name, avatar: '♛', connected: true }],
      board: Array(9).fill(null),
      turn: null,
      winner: null,
      draw: false,
      lastActivity: Date.now()
    };
    rooms.set(room.code, room);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    callback({ room: publicRoom(room) });
    emitRoom(room);
  });

  socket.on('room:join', (payload = {}, callback = () => {}) => {
    const name = cleanName(payload.name);
    const code = typeof payload.code === 'string' ? payload.code.trim().toUpperCase() : '';
    const room = rooms.get(code);
    if (!name) return callback({ error: 'یک نام معتبر وارد کن.' });
    if (!room) return callback({ error: 'میزی با این کد پیدا نشد.' });

    const existing = room.players.find(player => player.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (existing && !existing.connected) {
      const previousId = existing.id;
      existing.id = socket.id;
      existing.connected = true;
      if (room.turn === previousId) room.turn = socket.id;
      if (room.winner === previousId) room.winner = socket.id;
    } else {
      if (room.status !== 'waiting') return callback({ error: 'این بازی شروع شده است.' });
      if (room.players.length >= 2) return callback({ error: 'ظرفیت میز تکمیل است.' });
      if (existing) return callback({ error: 'این نام قبلاً انتخاب شده است.' });
      room.players.push({ id: socket.id, name, avatar: '✦', connected: true });
    }

    socket.join(room.code);
    socket.data.roomCode = room.code;
    room.lastActivity = Date.now();
    callback({ room: publicRoom(room) });
    emitRoom(room);
  });

  socket.on('game:start', (_payload = {}, callback = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return callback({ error: 'میز دیگر وجود ندارد.' });
    if (room.hostId !== socket.id) return callback({ error: 'فقط میزبان می‌تواند بازی را شروع کند.' });
    if (room.players.length !== 2 || room.players.some(player => !player.connected)) {
      return callback({ error: 'برای شروع، هر دو بازیکن باید حاضر باشند.' });
    }
    room.status = 'playing';
    room.board = Array(9).fill(null);
    room.turn = room.players[0].id;
    room.winner = null;
    room.draw = false;
    room.lastActivity = Date.now();
    emitRoom(room);
    callback({ ok: true });
  });

  socket.on('game:move', (payload = {}, callback = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.status !== 'playing') return callback({ error: 'بازی در حال اجرا نیست.' });
    const index = Number(payload.index);
    if (!Number.isInteger(index) || index < 0 || index > 8) return callback({ error: 'حرکت نامعتبر است.' });
    if (room.turn !== socket.id) return callback({ error: 'هنوز نوبت تو نیست.' });
    if (room.board[index] !== null) return callback({ error: 'این خانه قبلاً انتخاب شده.' });

    const playerIndex = room.players.findIndex(player => player.id === socket.id);
    room.board[index] = playerIndex === 0 ? 'X' : 'O';
    const line = WIN_LINES.find(([a,b,c]) => room.board[a] && room.board[a] === room.board[b] && room.board[b] === room.board[c]);
    if (line) {
      room.status = 'finished';
      room.winner = socket.id;
    } else if (room.board.every(Boolean)) {
      room.status = 'finished';
      room.draw = true;
    } else {
      room.turn = room.players.find(player => player.id !== socket.id)?.id || null;
    }
    room.lastActivity = Date.now();
    emitRoom(room);
    callback({ ok: true });
  });

  socket.on('game:rematch', (_payload = {}, callback = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return callback({ error: 'فقط میزبان می‌تواند بازی تازه‌ای آغاز کند.' });
    if (room.players.length !== 2 || room.players.some(player => !player.connected)) {
      return callback({ error: 'هر دو بازیکن باید آنلاین باشند.' });
    }
    room.status = 'playing';
    room.board = Array(9).fill(null);
    room.turn = room.players[0].id;
    room.winner = null;
    room.draw = false;
    room.lastActivity = Date.now();
    emitRoom(room);
    callback({ ok: true });
  });

  socket.on('room:leave', () => leaveCurrentRoom(socket));
  socket.on('disconnect', () => leaveCurrentRoom(socket));
});

function leaveCurrentRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  if (!room) return;
  const player = room.players.find(item => item.id === socket.id);
  if (player) player.connected = false;
  if (room.hostId === socket.id) {
    const nextHost = room.players.find(item => item.connected);
    if (nextHost) room.hostId = nextHost.id;
  }
  room.lastActivity = Date.now();
  socket.leave(code);
  emitRoom(room);
  finishRoomIfEmpty(room);
  delete socket.data.roomCode;
}

setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [code, room] of rooms) {
    if (room.lastActivity < cutoff) rooms.delete(code);
  }
}, 5 * 60 * 1000).unref();

const PORT = Number(process.env.PORT) || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Victoria Club is listening on port ${PORT}`);
});
