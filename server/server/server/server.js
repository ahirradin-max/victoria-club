const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const { createRoom, joinRoom, leaveRoom, getRoom, rooms } = require('./rooms');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: '*', methods: ['GET','POST'] },
  pingTimeout: 20000,
  pingInterval: 10000
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// ===== پینگ برای cron-job.org =====
app.get('/health', (req, res) => res.json({ status: 'ok', rooms: rooms.size, time: new Date().toISOString() }));

// ===== اطلاعات یک اتاق =====
app.get('/api/room/:code', (req, res) => {
  const room = getRoom(req.params.code);
  if (!room) return res.status(404).json({ error: 'اتاق پیدا نشد' });
  res.json({ code: room.code, gameType: room.gameType, players: room.players.length, maxPlayers: room.maxPlayers, status: room.status });
});

// ===== Socket.IO =====
io.on('connection', (socket) => {

  // --- ساخت اتاق ---
  socket.on('create_room', ({ name, gameType, maxPlayers }, cb) => {
    if (!name?.trim()) return cb({ error: 'نام را وارد کنید.' });
    const room = createRoom(socket.id, name.trim(), gameType || 'tictactoe', maxPlayers || 2);
    socket.join(room.code);
    socket.data = { code: room.code, name: name.trim() };
    cb({ room });
    console.log(`[${room.code}] created by ${name} — game: ${gameType}`);
  });

  // --- پیوستن به اتاق ---
  socket.on('join_room', ({ code, name }, cb) => {
    if (!name?.trim() || !code?.trim()) return cb({ error: 'نام و کد را وارد کنید.' });
    const result = joinRoom(code.trim(), socket.id, name.trim());
    if (result.error) return cb(result);

    socket.join(result.room.code);
    socket.data = { code: result.room.code, name: name.trim() };

    // به همه در اتاق بگو
    io.to(result.room.code).emit('room_update', publicRoom(result.room));
    cb({ room: result.room, reconnected: result.reconnected });
    console.log(`[${result.room.code}] ${name} joined (reconnect: ${!!result.reconnected})`);
  });

  // --- شروع بازی (فقط میزبان) ---
  socket.on('start_game', ({ code }, cb) => {
    const room = getRoom(code);
    if (!room) return cb?.({ error: 'اتاق پیدا نشد' });
    if (room.hostId !== socket.id) return cb?.({ error: 'فقط میزبان می‌تواند بازی را شروع کند.' });
    if (room.players.length < 2) return cb?.({ error: 'حداقل دو بازیکن لازم است.' });

    room.status = 'playing';
    room.state = initGameState(room.gameType, room.players);
    room.lastActivity = Date.now();

    io.to(code).emit('game_started', { state: room.state, players: room.players });
    cb?.({ ok: true });
  });

  // --- حرکت بازیکن ---
  socket.on('make_move', ({ code, move }, cb) => {
    const room = getRoom(code);
    if (!room || room.status !== 'playing') return cb?.({ error: 'بازی فعال نیست.' });

    const result = applyMove(room, socket.id, move);
    if (result.error) return cb?.({ error: result.error });

    room.lastActivity = Date.now();
    io.to(code).emit('state_update', { state: room.state, lastMove: move, by: socket.id });

    if (result.winner) {
      const winner = room.players.find(p => p.id === result.winner);
      if (winner) winner.score++;
      room.status = 'finished';
      io.to(code).emit('game_over', { winner: result.winner, winnerName: winner?.name, scores: room.players.map(p=>({name:p.name,score:p.score})), draw: result.draw });
    }
    cb?.({ ok: true });
  });

  // --- پیام چت ---
  socket.on('chat', ({ code, text }) => {
    const room = getRoom(code);
    if (!room || !text?.trim()) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    io.to(code).emit('chat_msg', { name: player.name, avatar: player.avatar, text: text.trim().slice(0,120), ts: Date.now() });
  });

  // --- بازی دوباره ---
  socket.on('play_again', ({ code }) => {
    const room = getRoom(code);
    if (!room || room.hostId !== socket.id) return;
    room.status = 'playing';
    room.state = initGameState(room.gameType, room.players);
    io.to(code).emit('game_started', { state: room.state, players: room.players });
  });

  // --- قطع اتصال ---
  socket.on('disconnect', () => {
    const { code, name } = socket.data || {};
    if (!code) return;
    leaveRoom(code, socket.id);
    const room = getRoom(code);
    if (room) io.to(code).emit('player_left', { name, players: room.players });
    console.log(`[${code}] ${name} disconnected`);
  });

});

// ===== منطق بازی‌ها روی سرور =====
function initGameState(gameType, players) {
  if (gameType === 'tictactoe') {
    return { board: Array(9).fill(null), turn: players[0].id, moves: 0 };
  }
  if (gameType === 'dots') {
    const size = 4;
    return {
      hLines: Array(size+1).fill(null).map(()=>Array(size).fill(false)),
      vLines: Array(size).fill(null).map(()=>Array(size+1).fill(false)),
      boxes: Array(size).fill(null).map(()=>Array(size).fill(null)),
      turn: players[0].id,
      scores: Object.fromEntries(players.map(p=>[p.id,0]))
    };
  }
  if (gameType === 'backgammon') {
    return initBackgammon(players);
  }
  if (gameType === 'quiz') {
    return { q: 0, scores: Object.fromEntries(players.map(p=>[p.id,0])), answered: {}, total: 10 };
  }
  return {};
}

function applyMove(room, playerId, move) {
  const { gameType, state, players } = room;

  if (gameType === 'tictactoe') {
    if (state.turn !== playerId) return { error: 'نوبت شما نیست.' };
    if (state.board[move.index] !== null) return { error: 'این خانه پر است.' };
    const symbol = players.findIndex(p=>p.id===playerId) === 0 ? 'X' : 'O';
    state.board[move.index] = symbol;
    state.moves++;
    const winner = checkTTT(state.board, symbol) ? playerId : null;
    const draw = !winner && state.moves === 9;
    if (!winner && !draw) state.turn = players.find(p=>p.id!==playerId).id;
    return { winner, draw };
  }

  if (gameType === 'dots') {
    if (state.turn !== playerId) return { error: 'نوبت شما نیست.' };
    const { type, r, c } = move;
    if (type === 'h') state.hLines[r][c] = true;
    else state.vLines[r][c] = true;
    const size = 4;
    let boxClosed = false;
    for (let i=0;i<size;i++) for (let j=0;j<size;j++) {
      if (!state.boxes[i][j] && state.hLines[i][j] && state.hLines[i+1][j] && state.vLines[i][j] && state.vLines[i][j+1]) {
        state.boxes[i][j] = playerId; state.scores[playerId]++; boxClosed = true;
      }
    }
    if (!boxClosed) state.turn = players.find(p=>p.id!==playerId).id;
    const totalBoxes = size*size;
    const filled = Object.values(state.scores).reduce((a,b)=>a+b,0);
    if (filled === totalBoxes) {
      const maxScore = Math.max(...Object.values(state.scores));
      const winners = Object.entries(state.scores).filter(([,s])=>s===maxScore);
      return { winner: winners.length===1 ? winners[0][0] : null, draw: winners.length>1 };
    }
    return {};
  }

  return {};
}

function checkTTT(b, s) {
  const w=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  return w.some(([a,c,d])=>b[a]===s&&b[c]===s&&b[d]===s);
}

function initBackgammon(players) {
  const board = Array(24).fill(null).map(()=>({count:0,color:null}));
  [[0,2,'w'],[5,5,'b'],[7,3,'b'],[11,5,'w'],[12,5,'b'],[16,3,'w'],[18,5,'w'],[23,2,'b']].forEach(([i,c,col])=>{board[i]={count:c,color:col}});
  return { board, bar:{w:0,b:0}, off:{w:0,b:0}, turn: players[0].id, dice:[], phase:'roll' };
}

function publicRoom(room) {
  return { code: room.code, gameType: room.gameType, players: room.players, status: room.status, maxPlayers: room.maxPlayers };
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`✦ Victoria Club server on port ${PORT}`));
