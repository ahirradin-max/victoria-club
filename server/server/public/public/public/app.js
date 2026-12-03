// ===== تنظیم آدرس سرور =====
// بعد از انتشار روی Render، این آدرس را با آدرس Web Service خودت عوض کن
const SERVER_URL = location.hostname === 'localhost'
  ? 'http://localhost:3000'
  : 'https://victoria-club-server.onrender.com';

// ===== کمکی‌ها =====
const $ = s => document.querySelector(s);
const fa = n => String(n).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);

function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  setTimeout(() => t.className = 'toast', 3000);
}

function openCreate(gameId) {
  const sel = $('#cGame');
  sel.innerHTML = ONLINE_GAMES.map(g => `<option value="${g.id}">${g.n}</option>`).join('');
  if (gameId) sel.value = gameId;
  $('#cName').value = localStorage.getItem('vc_name') || '';
  $('#mCreate').classList.add('open');
  document.body.classList.add('lock');
}
function openJoin() {
  $('#jName').value = localStorage.getItem('vc_name') || '';
  $('#mJoin').classList.add('open');
  document.body.classList.add('lock');
}
function closeAll() {
  document.querySelectorAll('.modal').forEach(m => m.classList.remove('open'));
  document.body.classList.remove('lock');
}

// ===== ساخت میز =====
function doCreate() {
  const name = $('#cName').value.trim();
  const game = $('#cGame').value;
  const max  = $('#cMax').value;
  if (!name) return toast('نامت را بنویس.', true);
  localStorage.setItem('vc_name', name);
  location.href = `game.html?mode=create&game=${game}&max=${max}&name=${encodeURIComponent(name)}`;
}

// ===== ورود با کد =====
function doJoin() {
  const name = $('#jName').value.trim();
  const code = $('#jCode').value.trim().toUpperCase();
  if (!name) return toast('نامت را بنویس.', true);
  if (code.length !== 6) return toast('کد میز باید شش حرف باشد.', true);
  localStorage.setItem('vc_name', name);
  location.href = `game.html?mode=join&code=${code}&name=${encodeURIComponent(name)}`;
}

// ===== رندر لیست بازی‌ها =====
function renderOnline() {
  $('#onlineList').innerHTML = ONLINE_GAMES.map(g => `
    <article class="card" onclick="openCreate('${g.id}')">
      <div class="head">${g.i}<span class="ribbon online">آنلاین</span></div>
      <div class="body">
        <h3>${g.n}</h3><p>${g.d}</p>
        <div class="row"><span class="pcount">${fa(g.min)} تا ${fa(g.max)} نفر</span><span>ساخت میز ←</span></div>
      </div>
    </article>`).join('');
}

let filter = 'all';
function renderOffline() {
  const out = OFFLINE_GAMES.filter(g => filter === 'all' || g.p === filter);
  $('#offlineList').innerHTML = out.map(g => `
    <article class="card" onclick="toast('این بازی در بسته بعدی اضافه می‌شود.')">
      <div class="head">${g.i}</div>
      <div class="body">
        <h3>${g.n}</h3><p>${g.d}</p>
        <div class="row"><span class="pcount">${g.pl}</span><span>بازی ←</span></div>
      </div>
    </article>`).join('');
}

document.querySelectorAll('#filters .chip').forEach(c => c.onclick = () => {
  document.querySelectorAll('#filters .chip').forEach(x => x.classList.remove('on'));
  c.classList.add('on'); filter = c.dataset.f; renderOffline();
});

// منوی موبایل
const bg = $('#bg'), mm = $('#mm');
if (bg) {
  bg.onclick = () => { bg.classList.toggle('on'); mm.classList.toggle('open'); document.body.classList.toggle('lock'); };
  mm.querySelectorAll('a,button').forEach(el => el.onclick = () => { bg.classList.remove('on'); mm.classList.remove('open'); document.body.classList.remove('lock'); });
}

// بستن مودال با کلیک بیرون و کلید Esc
document.querySelectorAll('.modal').forEach(m => m.onclick = e => { if (e.target === m) closeAll(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });

renderOnline();
renderOffline();
