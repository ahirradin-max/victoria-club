(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  let currentRoom = null;
  let socket = null;
  let toastTimer;
  let reconnectTimer = null;
  let intentionalLeave = false;
  let requestCounter = 0;
  const pending = new Map();

  function toast(message) {
    const node = $('#toast');
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
  }
  function playerId() {
    let id = localStorage.getItem('vc_player_id');
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : 'vc-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      localStorage.setItem('vc_player_id', id);
    }
    return id;
  }
  function savedName() { return localStorage.getItem('vc_name') || ''; }
  function showModal(id) {
    document.querySelectorAll('.modal').forEach(modal => modal.classList.remove('open'));
    const modal = document.getElementById(id);
    modal.classList.add('open');
    document.body.classList.add('modal-open');
    const input = modal.querySelector('input');
    if (input) setTimeout(() => input.focus(), 80);
  }
  function closeModals() {
    document.querySelectorAll('.modal').forEach(modal => modal.classList.remove('open'));
    document.body.classList.remove('modal-open');
  }
  function saveName(value) {
    const name = value.trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, 18);
    if (name) localStorage.setItem('vc_name', name);
    return name;
  }
  function setError(id, message) { $(id).textContent = message || ''; }

  document.querySelectorAll('[data-open-create]').forEach(button => button.addEventListener('click', () => {
    $('#create-name').value = savedName();
    setError('#create-error', '');
    showModal('create-modal');
  }));
  document.querySelectorAll('[data-open-join]').forEach(button => button.addEventListener('click', () => {
    $('#join-name').value = savedName();
    setError('#join-error', '');
    showModal('join-modal');
  }));
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', closeModals));
  document.querySelectorAll('.modal').forEach(modal => modal.addEventListener('click', event => {
    if (event.target === modal) closeModals();
  }));
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModals(); });

  async function createRoom(name) {
    const response = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, playerId: playerId() })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'ساخت میز ناموفق بود.');
    connectRoom(data.code, name, '#create-error');
  }

  function connectRoom(code, name, errorTarget) {
    intentionalLeave = false;
    clearTimeout(reconnectTimer);
    if (socket) {
      try { socket.close(); } catch {}
    }
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const query = new URLSearchParams({ name, playerId: playerId() });
    const ws = new WebSocket(protocol + '//' + location.host + '/ws/' + encodeURIComponent(code) + '?' + query);
    socket = ws;
    ws.addEventListener('open', () => setError(errorTarget, ''));
    ws.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'ready') {
        enterRoom(message.room);
        return;
      }
      if (message.type === 'event' && message.event === 'room:update') {
        if (currentRoom && message.room.code === currentRoom.code) renderRoom(message.room);
        return;
      }
      if (message.type === 'ack' && pending.has(message.requestId)) {
        const callback = pending.get(message.requestId);
        pending.delete(message.requestId);
        callback(message);
        if (message.error) toast(message.error);
        return;
      }
      if (message.type === 'error') toast(message.error || 'خطای ارتباطی.');
    });
    ws.addEventListener('error', () => {
      if (socket === ws) setError(errorTarget, 'اتصال برقرار نشد؛ آدرس یا کد میز را بررسی کن.');
    });
    ws.addEventListener('close', () => {
      if (socket !== ws) return;
      for (const [id, callback] of pending) {
        callback({ error: 'ارتباط قطع شد.' });
        pending.delete(id);
      }
      if (currentRoom && !intentionalLeave) {
        toast('ارتباط قطع شد؛ تلاش برای اتصال دوباره...');
        reconnectTimer = setTimeout(() => {
          if (currentRoom && !intentionalLeave) connectRoom(currentRoom.code, savedName(), errorTarget);
        }, 1800);
      }
    });
  }

  function send(event, payload = {}, callback = () => {}) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      callback({ error: 'اتصال برقرار نیست؛ چند لحظه بعد دوباره تلاش کن.' });
      return;
    }
    const requestId = String(++requestCounter);
    pending.set(requestId, callback);
    socket.send(JSON.stringify({ event, payload, requestId }));
  }

  $('#create-submit').addEventListener('click', async () => {
    const name = saveName($('#create-name').value);
    if (!name) return setError('#create-error', 'اول نامت را وارد کن.');
    const button = $('#create-submit');
    button.disabled = true;
    try {
      await createRoom(name);
      closeModals();
    } catch (error) {
      setError('#create-error', error.message);
    } finally {
      button.disabled = false;
    }
  });

  $('#join-code').addEventListener('input', event => {
    event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('#join-submit').addEventListener('click', () => {
    const name = saveName($('#join-name').value);
    const code = $('#join-code').value.trim().toUpperCase();
    if (!name) return setError('#join-error', 'اول نامت را وارد کن.');
    if (code.length !== 6) return setError('#join-error', 'کد میز باید شش کاراکتر باشد.');
    connectRoom(code, name, '#join-error');
  });

  function enterRoom(room) {
    currentRoom = room;
    closeModals();
    $('#room-view').hidden = false;
    document.body.style.overflow = 'hidden';
    $('#room-code').textContent = room.code;
    renderRoom(room);
  }

  function renderRoom(room) {
    if (!currentRoom || room.code !== currentRoom.code) return;
    currentRoom = room;
    $('#room-code').textContent = room.code;
    $('#players').innerHTML = room.players.map((player, index) => {
      const connected = player.connected;
      return '<div class="player ' + (connected ? '' : 'offline') + '">' +
        '<span class="avatar">' + (index === 0 ? '♛' : '✦') + '</span>' +
        '<b>' + escapeHtml(player.name) + (player.id === room.hostId ? ' · میزبان' : '') + '</b>' +
        '<small>' + (connected ? (index === 0 ? 'بازیکن X' : 'بازیکن O') : 'قطع اتصال') + '</small></div>';
    }).join('');
    const ready = room.players.length === 2 && room.players.every(player => player.connected);
    $('#start-game').hidden = room.status !== 'waiting';
    $('#start-game').disabled = !ready || playerId() !== room.hostId;
    $('#room-status').textContent = room.status === 'waiting'
      ? (ready ? 'هر دو بازیکن حاضرند؛ میزبان می‌تواند بازی را شروع کند.' : 'منتظر ورود بازیکن دوم...')
      : room.status === 'finished' ? 'این دور به پایان رسید.' : 'بازی در جریان است.';
    $('#board-wrap').hidden = room.status === 'waiting';
    if (room.status !== 'waiting') renderBoard(room);
  }

  function renderBoard(room) {
    $('#board').innerHTML = room.board.map((value, index) =>
      '<button class="cell" data-index="' + index + '" aria-label="خانه ' + (index + 1) + '"' +
      (value || room.status !== 'playing' || room.turn !== playerId() ? ' disabled' : '') + '>' +
      (value || '') + '</button>'
    ).join('');
    $('#board').querySelectorAll('.cell').forEach(cell => cell.addEventListener('click', () => {
      send('game:move', { index: Number(cell.dataset.index) });
    }));
    const myTurn = room.turn === playerId();
    $('#turn-label').textContent = room.status === 'playing' ? (myTurn ? 'نوبت توست' : 'نوبت حریف') : 'پایان بازی';
    let result = '';
    if (room.winner) result = room.winner === playerId() ? 'تبریک! تو برنده شدی.' : 'این دور را حریف برد.';
    else if (room.draw) result = 'مساوی شد!';
    $('#game-result').textContent = result;
    $('#rematch').hidden = room.status !== 'finished' || playerId() !== room.hostId;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  }

  $('#start-game').addEventListener('click', () => send('game:start'));
  $('#rematch').addEventListener('click', () => send('game:rematch'));
  $('#copy-code').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#room-code').textContent);
      toast('کد میز کپی شد.');
    } catch {
      toast('کپی خودکار ممکن نیست؛ کد را دستی انتخاب کن.');
    }
  });
  $('#leave-room').addEventListener('click', () => {
    intentionalLeave = true;
    clearTimeout(reconnectTimer);
    if (socket?.readyState === WebSocket.OPEN) send('room:leave', {}, () => socket.close());
    else if (socket) socket.close();
    currentRoom = null;
    $('#room-view').hidden = true;
    document.body.style.overflow = '';
    toast('از میز خارج شدی.');
  });
})();