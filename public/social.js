(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let user = null, authMode = 'login', activeGroup = null, chatTimer = null, lastMessageId = 0, activeDMUser = null, dmTimer = null, lastDMMessageId = 0;
  const roleRank = { member:0, moderator:1, admin:2, super_admin:3, owner:4 };
  const roleNames = { member:'عضو', moderator:'ناظر', admin:'مدیر', super_admin:'مدیر ارشد', owner:'مالک' };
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
  const toB64url = bytes => btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const fromB64url = value => Uint8Array.from(
    atob(value.replace(/-/g, '+').replace(/_/g, '/')),
    c => c.charCodeAt(0)
  );
  async function derivePasswordKey(password, salt) {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({
      name: 'PBKDF2', salt: fromB64url(salt), iterations: 310000, hash: 'SHA-256'
    }, material, 256);
    return toB64url(new Uint8Array(bits));
  }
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
    $('#admin-open').hidden = !user || (roleRank[user.role] ?? 0) < roleRank.admin;
    syncAccountPanel();
  }
  async function loadMe() {
    try { const data = await api('/me'); user = data.user; }
    catch { user = null; }
    paintUser();
    if (user) { loadGroups(); checkOwnerSetup(); loadDMPeople(); }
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
  async function loadAdminUsers(query = '') {
    const data = await api('/admin/users?q=' + encodeURIComponent(query));
    const actorRank = roleRank[user?.role] ?? 0;
    $('#admin-user-list').innerHTML = data.users.map(target => {
      const targetRank = roleRank[target.role] ?? 0;
      const canBan = target.id !== user.id && target.role !== 'owner' && targetRank < actorRank;
      const canRole = actorRank >= roleRank.super_admin && target.id !== user.id && target.role !== 'owner' && targetRank < actorRank;
      const options = ['member','moderator','admin','super_admin'].filter(r => roleRank[r] < actorRank).map(r => '<option value="'+r+'" '+(target.role===r?'selected':'')+'>'+roleNames[r]+'</option>').join('');
      return '<div class="admin-user-row"><div class="admin-user-meta"><b>'+escapeHtml(target.display_name || target.username)+'</b><span>@'+escapeHtml(target.username)+' · '+roleNames[target.role]+'</span><small>'+Number(target.coins).toLocaleString('fa-IR')+' سکه · '+(target.banned?'مسدود':'فعال')+'</small></div><div class="admin-user-actions">'+(canRole?'<select data-role-user="'+target.id+'">'+options+'</select>':'')+(canBan?'<button class="button button-outline" data-ban-user="'+target.id+'" data-banned="'+target.banned+'">'+(target.banned?'رفع مسدودی':'مسدودسازی')+'</button>':'')+'</div></div>';
    }).join('') || '<div class="empty-state">کاربری پیدا نشد.</div>';
  }
  async function loadAnnouncements() {
    const data = await api('/admin/announcements');
    $('#announcement-list').innerHTML = (data.announcements || []).map(a => '<div class="announcement-item"><b>'+escapeHtml(a.title)+'</b><p>'+escapeHtml(a.body)+'</p></div>').join('') || '<div class="empty-state">هنوز اعلانی منتشر نشده.</div>';
    $('#announcement-compose').hidden = (roleRank[user?.role] ?? 0) < roleRank.admin;
  }
  async function openAdmin() {
    try {
      const overview = await api('/admin/overview');
      const s = overview.stats;
      $('#admin-stats').innerHTML = [['کاربران',s.users],['مسدودشده',s.banned],['گروه‌ها',s.groups],['پیام‌ها',s.messages]].map(([label,value]) => '<div><b>'+Number(value).toLocaleString('fa-IR')+'</b><span>'+label+'</span></div>').join('');
      await Promise.all([loadAdminUsers(),loadAnnouncements()]);
      $('#admin-panel').hidden = false;
      $('#admin-panel').scrollIntoView({behavior:'smooth',block:'center'});
    } catch(e) { alert(e.message); }
  }
  $('#admin-open').addEventListener('click', openAdmin);
  $('#admin-close').addEventListener('click', () => { $('#admin-panel').hidden = true; });
  $('#admin-user-search-btn').addEventListener('click', () => loadAdminUsers($('#admin-user-search').value.trim()).catch(e=>alert(e.message)));
  $('#admin-user-list').addEventListener('change', async e => {
    const select = e.target.closest('[data-role-user]');
    if (!select) return;
    try { await api('/admin/users/'+select.dataset.roleUser+'/role',{method:'POST',body:JSON.stringify({role:select.value})}); await loadAdminUsers($('#admin-user-search').value.trim()); }
    catch(err) { alert(err.message); }
  });
  $('#admin-user-list').addEventListener('click', async e => {
    const button = e.target.closest('[data-ban-user]');
    if (!button) return;
    const action = button.dataset.banned === '1' ? 'unban' : 'ban';
    try { await api('/admin/users/'+button.dataset.banUser+'/'+action,{method:'POST',body:JSON.stringify({reason:'اقدام از پنل مدیریت'})}); await loadAdminUsers($('#admin-user-search').value.trim()); }
    catch(err) { alert(err.message); }
  });
  $('#announcement-submit').addEventListener('click', async () => {
    const title=$('#announcement-title').value.trim(), body=$('#announcement-body').value.trim();
    try { await api('/admin/announcements',{method:'POST',body:JSON.stringify({title,body})}); $('#announcement-title').value=''; $('#announcement-body').value=''; await loadAnnouncements(); }
    catch(e) { alert(e.message); }
  });
  $('#owner-bootstrap-submit').addEventListener('click', async () => {
    const button=$('#owner-bootstrap-submit'); button.disabled=true; $('#owner-bootstrap-error').textContent='';
    try { await api('/owner/bootstrap',{method:'POST',body:JSON.stringify({setupSecret:$('#owner-setup-secret').value})}); user.role='owner'; $('#owner-setup-secret').value=''; paintUser(); $('#owner-bootstrap').hidden=true; alert('حساب تو حالا Owner است.'); }
    catch(e) { $('#owner-bootstrap-error').textContent=e.message; }
    finally { button.disabled=false; }
  });
  async function checkOwnerSetup() {
    try {
      const response=await fetch('/api/social/owner/status',{credentials:'same-origin'});
      const data=await response.json();
      $('#owner-bootstrap').hidden=!user || data.initialized || !data.configured;
    } catch { $('#owner-bootstrap').hidden=true; }
  }
  async function loadDMPeople(query = '') {
    if (!user) { $('#dm-people').innerHTML = '<div class="empty-state">برای استفاده از پیام خصوصی وارد حساب شو.</div>'; return; }
    try {
      const data = query ? await api('/people?q='+encodeURIComponent(query)) : await api('/dm/conversations');
      const people = query ? data.people : data.conversations;
      $('#dm-people').innerHTML = (people || []).map(p => '<button class="dm-person" data-dm-user="'+p.id+'" data-dm-name="'+escapeHtml(p.display_name || p.username)+'"><b>'+escapeHtml(p.display_name || p.username)+'</b><span>@'+escapeHtml(p.username)+'</span>'+(p.last_message?'<small>'+escapeHtml(p.last_message)+'</small>':'')+'</button>').join('') || '<div class="empty-state">'+(query?'کاربری پیدا نشد.':'هنوز گفت‌وگویی نداری؛ یک نفر را جست‌وجو کن.')+'</div>';
    } catch(e) { $('#dm-people').innerHTML='<div class="empty-state">'+escapeHtml(e.message)+'</div>'; }
  }
  async function openDM(id, name) {
    activeDMUser={id,name};
    $('#dm-chat-name').textContent=name;
    $('#dm-conversation').hidden=false;
    $('#dm-feed').innerHTML='';
    lastDMMessageId=0;
    await loadDMMessages();
    clearInterval(dmTimer);
    dmTimer=setInterval(loadDMMessages,3500);
    $('#dm-conversation').scrollIntoView({behavior:'smooth',block:'center'});
  }
  async function loadDMMessages() {
    if(!activeDMUser) return;
    try {
      const data=await api('/dm/'+encodeURIComponent(activeDMUser.id)+'/messages');
      const messages=data.messages||[];
      if(messages.length && messages[messages.length-1].id!==lastDMMessageId) {
        lastDMMessageId=messages[messages.length-1].id;
        $('#dm-feed').innerHTML=messages.map(m=>'<div class="chat-message '+(m.sender_id===user?.id?'mine':'')+'"><b>'+(m.sender_id===user?.id?'تو':escapeHtml(activeDMUser.name))+'</b><span>'+escapeHtml(m.body)+'</span></div>').join('');
        $('#dm-feed').scrollTop=$('#dm-feed').scrollHeight;
      }
    } catch(e) { clearInterval(dmTimer); $('#dm-feed').innerHTML='<div class="empty-state">'+escapeHtml(e.message)+'</div>'; }
  }
  $('#dm-search-btn').addEventListener('click',()=>loadDMPeople($('#dm-search').value.trim()));
  $('#dm-search').addEventListener('keydown',e=>{if(e.key==='Enter')loadDMPeople(e.target.value.trim());});
  $('#dm-people').addEventListener('click',e=>{
    const button=e.target.closest('[data-dm-user]');
    if(button) openDM(button.dataset.dmUser,button.dataset.dmName);
  });
  $('#dm-close').addEventListener('click',()=>{activeDMUser=null;clearInterval(dmTimer);$('#dm-conversation').hidden=true;});
  $('#dm-form').addEventListener('submit',async e=>{
    e.preventDefault();
    const input=$('#dm-input'),message=input.value.trim();
    if(!message||!activeDMUser)return;
    input.value='';
    try{await api('/dm/'+encodeURIComponent(activeDMUser.id)+'/messages',{method:'POST',body:JSON.stringify({message})});await loadDMMessages();await loadDMPeople();}
    catch(err){input.value=message;alert(err.message);}
  });
  $('#account-open').addEventListener('click', () => { setAuthMode('login'); show('account-modal'); });
  $('#account-cta').addEventListener('click', () => { setAuthMode('login'); show('account-modal'); });
  document.querySelectorAll('[data-auth-mode]').forEach(b => b.addEventListener('click', () => setAuthMode(b.dataset.authMode)));
  document.querySelectorAll('[data-account-close]').forEach(b => b.addEventListener('click', () => hide('account-modal')));
  $('#auth-submit').addEventListener('click', async () => {
    const username = $('#auth-username').value.trim(), password = $('#auth-password').value;
    $('#auth-submit').disabled = true; $('#auth-error').textContent = '';
    try {
      if (password.length > 128 || (authMode === 'register' && password.length < 10)) {
        throw new Error('رمز عبور برای ثبت‌نام باید حداقل ۱۰ نویسه و حداکثر ۱۲۸ نویسه باشد.');
      }
      let body;
      if (authMode === 'register') {
        const passwordSalt = toB64url(crypto.getRandomValues(new Uint8Array(16)));
        const passwordKey = await derivePasswordKey(password, passwordSalt);
        body = { username, displayName: $('#auth-display').value.trim(), passwordSalt, passwordKey };
      } else {
        const challenge = await api('/challenge?username=' + encodeURIComponent(username));
        const passwordKey = await derivePasswordKey(password, challenge.salt);
        body = { username, passwordKey };
      }
      const data = await api(authMode === 'login' ? '/login' : '/register', {method:'POST',body:JSON.stringify(body)});
      $('#auth-password').value = '';
      user = data.user; paintUser(); hide('account-modal'); loadGroups(); checkOwnerSetup(); loadDMPeople();
    } catch(e) { $('#auth-error').textContent = e.message; }
    finally { $('#auth-submit').disabled = false; }
  });
  $('#auth-logout').addEventListener('click', async () => {
    try { await api('/logout',{method:'POST'}); } catch {}
    user = null; activeGroup = null; activeDMUser = null; clearInterval(chatTimer); clearInterval(dmTimer); $('#dm-conversation').hidden = true; $('#owner-bootstrap').hidden = true; $('#admin-panel').hidden = true; paintUser(); hide('account-modal'); loadGroups(); loadDMPeople();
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