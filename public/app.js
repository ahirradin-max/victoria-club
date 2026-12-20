(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const socket = io();
  let currentRoom = null;
  let toastTimer;

  function toast(message) {
    const node = $('#toast');
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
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

  $('#create-submit').addEventListener('click', () => {
    const name = saveName($('#create-name').value);
    if (!name) return setError('#create-error', 'اول نامت را وارد کن.');
    if (!socket.connected) return setError('#create-error', 'اتصال برقرار نیست؛ چند لحظه بعد دوباره امتحان کن.');
    socket.emit('room:create', { name }, response => {
      if (response?.error) return setError('#create-error', response.error);
      enterRoom(response.room);
    });
  });

  $('#join-code').addEventListener('input', event => {
    event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  $('#join-submit').addEventListener('click', () => {
    const name = saveName($('#join-name').value);
    const code = $('#join-code').value.trim().toUpperCase();
    if (!name) return setError('#join-error', 'اول نامت را وارد کن.');
    if (code.length !== 6) return setError('#join-error', 'کد میز باید شش کاراکتر باشد.');
    if (!socket.connected) return setError('#join-error', 'اتصال برقرار نیست؛ دوباره تلاش کن.');
    socket.emit('room:join', { name, code }, response => {
      if (response?.error) return setError('#join-error', response.error);
      enterRoom(response.room);
    });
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
    $('#start-game').disabled = !ready || socket.id !== room.hostId;
    $('#room-status').textContent = room.status === 'waiting'
      ? (ready ? 'هر دو بازیکن حاضرند؛ میزبان می‌تواند بازی را شروع کند.' : 'منتظر ورود بازیکن دوم...')
      : room.status === 'finished' ? 'این دور به پایان رسید.' : 'بازی در جریان است.';
    $('#board-wrap').hidden = room.status === 'waiting';
    if (room.status !== 'waiting') renderBoard(room);
  }

  function renderBoard(room) {
    $('#board').innerHTML = room.board.map((value, index) =>
      '<button class="cell" data-index="' + index + '" aria-label="خانه ' + (index + 1) + '"' +
      (value || room.status !== 'playing' || room.turn !== socket.id ? ' disabled' : '') + '>' +
      (value || '') + '</button>'
    ).join('');
    $('#board').querySelectorAll('.cell').forEach(cell => cell.addEventListener('click', () => {
      socket.emit('game:move', { index: Number(cell.dataset.index) }, response => {
        if (response?.error) toast(response.error);
      });
    }));
    const myTurn = room.turn === socket.id;
    $('#turn-label').textContent = room.status === 'playing' ? (myTurn ? 'نوبت توست' : 'نوبت حریف') : 'پایان بازی';
    let result = '';
    if (room.winner) {
      const winner = room.players.find(player => player.connected && player.id === room.winner);
      result = room.winner === socket.id ? 'تبریک! تو برنده شدی.' : 'این دور را حریف برد.';
      if (!winner) result = 'بازی به پایان رسید.';
    } else if (room.draw) result = 'مساوی شد!';
    $('#game-result').textContent = result;
    $('#rematch').hidden = room.status !== 'finished' || socket.id !== room.hostId;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  }

  $('#start-game').addEventListener('click', () => socket.emit('game:start', {}, response => {
    if (response?.error) toast(response.error);
  }));
  $('#rematch').addEventListener('click', () => socket.emit('game:rematch', {}, response => {
    if (response?.error) toast(response.error);
  }));
  $('#copy-code').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#room-code').textContent);
      toast('کد میز کپی شد.');
    } catch {
      toast('کپی خودکار ممکن نیست؛ کد را دستی انتخاب کن.');
    }
  });
  $('#leave-room').addEventListener('click', () => {
    socket.emit('room:leave');
    currentRoom = null;
    $('#room-view').hidden = true;
    document.body.style.overflow = '';
    toast('از میز خارج شدی.');
  });

  socket.on('room:update', room => {
    if (currentRoom && room.code === currentRoom.code) renderRoom(room);
  });
  socket.on('connect', () => {
    if (currentRoom) toast('اتصال دوباره برقرار شد؛ برای ورود مجدد از کد میز استفاده کن.');
  });
  socket.on('disconnect', () => {
    if (currentRoom) toast('ارتباط قطع شد. وضعیت میز ممکن است تغییر کند.');
  });
})();
