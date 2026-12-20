(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let user = null, authMode = 'login', activeGroup = null, chatTimer = null, lastMessageId = 0;
  const api = async (path, options = {}) => {
    const response = await fetch('/api/social' + path, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.body ? {'content-type':'application/json'} : {}), ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'درخواست انجام نشد.');
    return data;
  };
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const show = id => { document.querySelectorAll('.modal').forEach(x => x.classList.remove('open')); $('#'+id).classList.add('open'); document.body.classList.add('modal-open'); };
  const hide = id => { $('#'+id).classList.remove('open'); if (!document.querySelector('.modal.open')) document.body.classList.remove('modal-open'); };
  function setAuthMode(mode) {
    authMode = mode;
    document.querySelectorAll('[data-auth-mode]').forEach(b => b.classList.toggle('active', b.dataset.authMode === mode));
    $('#auth-display').hidden = mode !== 'register' || !!user;
    $('#auth-display-label').hidden = mode !== 'register' || !!user;
    $('#auth-password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    $('#auth-submit').textContent = mode === 'login' ? 'ورود' : 'ساخت حساب';
    $('#auth-error').textContent = '';
    syncAccountPanel();
  }
  function syncAccountPanel() {
    const loggedIn = !!user;
    $('#account-title').textContent = loggedIn ? 'حساب من' : (authMode === 'login' ? 'ورود به کلوب' : 'ساخت حساب ویکتوریا');
    $('#auth-tabs').hidden = loggedIn;
    ['auth-username-label','auth-username','auth-display-label','auth-display','auth-password-label','auth-password','auth-submit'].forEach(id => { $('#'+id).hidden = loggedIn || (id === 'auth-display-label' || id === 'auth-display') && authMode !== 'register'; });
    $('#auth-logout').hidden = !loggedIn;
    $('#account-summary').hidden = !loggedIn;
    $('#account-summary').textContent = loggedIn ? 'واردشده با نام کاربری ' + user.username + ' · موجودی ' + Number(user.coins).toLocaleString('fa-IR') + ' سکه' : '';
  }
  function paintUser() {
    const chip = $('#account-chip');
    chip.classList.toggle('online', !!user);
    $('#account-label').textContent = user ? (user.display_name || user.displayName || user.username) + ' · عضو کلوب' : 'مهمان · برای شروع وارد شو';
    $('#coin-count').innerHTML = user ? Number(user.coins).toLocaleString('fa-IR') + ' <small>سکه</small>' : '— <small>سکه</small>';
    $('#account-open').textContent = user ? 'حساب من' : 'ورود / ثبت‌نام';
    $('#account-cta').textContent = user ? 'حساب من' : 'ورود یا ساخت حساب';
    syncAccountPanel();
  }
  async function loadMe() {
    try { const data = await api('/me'); user = data.user; }
    catch { user = null; }
    paintUser();
    if (user) loadGroups();
  }
  async function loadGroups(query = '') {
    if (!user) { $('#group-list').innerHTML = '<div class="empty-state">برای دیدن و پیوستن به گروه‌ها وارد حساب شو.</div>'; return; }
    $('#group-list').innerHTML = '<div class="empty-state">در حال بارگذاری گروه‌ها...</div>';
    try {
      const data = await api('/groups?q=' + encodeURIComponent(query));
      if (!data.groups.length) { $('#group-list').innerHTML = '<div class="empty-state">گروهی پیدا نشد. اولین گروه را بساز!</div>'; return; }
      $('#group-list').innerHTML = data.groups.map(g => '<div class="group-item"><div><h4>'+escapeHtml(g.name)+'</h4><p>'+escapeHtml(g.description || 'بدون توضیحات')+'</p><span class="group-id">ID · '+escapeHtml(g.id)+'</span></div><button class="button button-outline" data-group-join="'+escapeHtml(g.id)+'">مشاهده / عضویت</button></div>').join('');
    } catch (e) { $('#group-list').innerHTML = '<div class="empty-state">'+escapeHtml(e.message)+'</div>'; }
  }
  async function openGroup(id) {
    try {
      const data = await api('/groups/'+encodeURIComponent(id));
      if (!data.membership) {
        await api('/groups/'+encodeURIComponent(id)+'/join', {method:'POST'});
      }
      activeGroup = data.group;
      $('#active-group-name').textContent = activeGroup.name + ' · ' + activeGroup.id;
      $('#group-chat-card').hidden = false;
      $('#group-chat-feed').innerHTML = '';
      lastMessageId = 0;
      await loadMessages();
      clearInterval(chatTimer);
      chatTimer = setInterval(loadMessages, 3500);
      $('#group-chat-card').scrollIntoView({behavior:'smooth',block:'center'});
    } catch(e) { alert(e.message); }
  }
  async function loadMessages() {
    if (!activeGroup) return;
    try {
      const data = await api('/groups/'+encodeURIComponent(activeGroup.id)+'/messages');
      const messages = data.messages || [];
      if (messages.length && messages[messages.length-1].id !== lastMessageId) {
        lastMessageId = messages[messages.length-1].id;
        $('#group-chat-feed').innerHTML = messages.map(m => '<div class="chat-message '+(m.sender_id === user?.id ? 'mine':'')+'"><b>'+(m.sender_id === user?.id ? 'تو' : 'عضو '+escapeHtml(m.sender_id.slice(0,7)))+'</b><span>'+escapeHtml(m.body)+'</span></div>').join('');
        $('#group-chat-feed').scrollTop = $('#group-chat-feed').scrollHeight;
      }
    } catch(e) { clearInterval(chatTimer); $('#group-chat-feed').innerHTML = '<div class="empty-state">'+escapeHtml(e.message)+'</div>'; }
  }
  $('#account-open').addEventListener('click', () => { setAuthMode('login'); show('account-modal'); });
  $('#account-cta').addEventListener('click', () => { setAuthMode('login'); show('account-modal'); });
  document.querySelectorAll('[data-auth-mode]').forEach(b => b.addEventListener('click', () => setAuthMode(b.dataset.authMode)));
  document.querySelectorAll('[data-account-close]').forEach(b => b.addEventListener('click', () => hide('account-modal')));
  $('#auth-submit').addEventListener('click', async () => {
    const username = $('#auth-username').value.trim(), password = $('#auth-password').value;
    const body = {username,password,displayName:$('#auth-display').value.trim()};
    $('#auth-submit').disabled = true; $('#auth-error').textContent = '';
    try {
      const data = await api(authMode === 'login' ? '/login' : '/register', {method:'POST',body:JSON.stringify(body)});
      user = data.user; paintUser(); hide('account-modal'); loadGroups();
    } catch(e) { $('#auth-error').textContent = e.message; }
    finally { $('#auth-submit').disabled = false; }
  });
  $('#auth-logout').addEventListener('click', async () => {
    try { await api('/logout',{method:'POST'}); } catch {}
    user = null; activeGroup = null; clearInterval(chatTimer); paintUser(); hide('account-modal'); loadGroups();
  });
  $('#group-create-open').addEventListener('click', () => {
    if (!user) { setAuthMode('login'); show('account-modal'); return; }
    $('#group-create-error').textContent = ''; show('group-create-modal');
  });
  document.querySelectorAll('[data-group-close]').forEach(b => b.addEventListener('click', () => hide('group-create-modal')));
  $('#group-create-submit').addEventListener('click', async () => {
    const name = $('#new-group-name').value.trim(), description = $('#new-group-description').value.trim();
    const button = $('#group-create-submit'); button.disabled = true; $('#group-create-error').textContent = '';
    try {
      const data = await api('/groups',{method:'POST',body:JSON.stringify({name,description})});
      user.coins = data.coins; paintUser(); hide('group-create-modal'); await loadGroups();
      await openGroup(data.group.id);
    } catch(e) { $('#group-create-error').textContent = e.message; }
    finally { button.disabled = false; }
  });
  $('#group-search-btn').addEventListener('click', () => loadGroups($('#group-search').value.trim()));
  $('#group-search').addEventListener('keydown', e => { if (e.key === 'Enter') loadGroups(e.target.value.trim()); });
  $('#group-list').addEventListener('click', e => {
    const button = e.target.closest('[data-group-join]');
    if (button) openGroup(button.dataset.groupJoin);
  });
  $('#group-chat-close').addEventListener('click', () => { activeGroup = null; clearInterval(chatTimer); $('#group-chat-card').hidden = true; });
  $('#group-chat-form').addEventListener('submit', async e => {
    e.preventDefault();
    const input = $('#group-chat-input'), message = input.value.trim();
    if (!message || !activeGroup) return;
    input.value = '';
    try { await api('/groups/'+encodeURIComponent(activeGroup.id)+'/messages',{method:'POST',body:JSON.stringify({message})}); await loadMessages(); }
    catch(err) { input.value = message; alert(err.message); }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { hide('account-modal'); hide('group-create-modal'); } });
  loadMe();
})();