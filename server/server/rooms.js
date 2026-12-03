const { v4: uuidv4 } = require('uuid');

const rooms = new Map();

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function createRoom(hostId, hostName, gameType, maxPlayers) {
  let code;
  do { code = generateCode(); } while (rooms.has(code));

  const room = {
    code,
    hostId,
    gameType,
    maxPlayers,
    status: 'waiting',   // waiting | playing | finished
    players: [{
      id: hostId,
      name: hostName,
      avatar: pickAvatar(hostName),
      score: 0,
      connected: true
    }],
    state: {},           // وضعیت بازی (هر بازی خودش پر می‌کند)
    createdAt: Date.now(),
    lastActivity: Date.now()
  };

  rooms.set(code, room);
  return room;
}

function joinRoom(code, playerId, playerName) {
  const room = rooms.get(code.toUpperCase());
  if (!room) return { error: 'اتاقی با این کد پیدا نشد.' };
  if (room.status === 'playing') {
    // اتصال مجدد بازیکن قبلی؟
    const existing = room.players.find(p => p.name === playerName);
    if (existing) { existing.id = playerId; existing.connected = true; return { room, reconnected: true }; }
    return { error: 'بازی شروع شده و جای جدید ندارد.' };
  }
  if (room.players.length >= room.maxPlayers) return { error: 'میز پر است.' };
  if (room.players.find(p => p.name === playerName)) return { error: 'این نام قبلاً در اتاق است.' };

  room.players.push({ id: playerId, name: playerName, avatar: pickAvatar(playerName), score: 0, connected: true });
  room.lastActivity = Date.now();
  return { room };
}

function leaveRoom(code, playerId) {
  const room = rooms.get(code);
  if (!room) return;
  const p = room.players.find(x => x.id === playerId);
  if (p) p.connected = false;
  room.lastActivity = Date.now();
  // اگر همه قطع شدند، اتاق را نگه دار تا ۳۰ دقیقه برای اتصال مجدد
}

function getRoom(code) { return rooms.get(code?.toUpperCase()); }

function cleanOldRooms() {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > 30 * 60 * 1000) rooms.delete(code);
  }
}

function pickAvatar(name) {
  const avatars = ['🎩','👒','🪖','🎭','👑','🧢','🎓','🪄'];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) & 0xffff;
  return avatars[h % avatars.length];
}

setInterval(cleanOldRooms, 10 * 60 * 1000);

module.exports = { createRoom, joinRoom, leaveRoom, getRoom, rooms };
