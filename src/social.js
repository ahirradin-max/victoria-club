import { DurableObject } from "cloudflare:workers";

const json = (data, status = 200, extraHeaders = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders }
});
const clean = (v, max = 40) => typeof v === "string" ? v.trim().replace(/[<>\u0000-\u001f]/g, "").slice(0, max) : "";
const constantTimeEqual = (left, right) => {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = new TextEncoder().encode(left), b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
};
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const fromB64url = value => Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")), c => c.charCodeAt(0));

export class SocialHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL,
        coins INTEGER NOT NULL DEFAULT 500, role TEXT NOT NULL DEFAULT 'member',
        banned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        owner_id TEXT NOT NULL, visibility TEXT NOT NULL DEFAULT 'public',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memberships (
        group_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
        joined_at INTEGER NOT NULL, PRIMARY KEY(group_id,user_id)
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL,
        scope_id TEXT NOT NULL, sender_id TEXT NOT NULL, body TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_scope_idx ON messages(scope,scope_id,id);
      CREATE TABLE IF NOT EXISTS wallet_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
        delta INTEGER NOT NULL, reason TEXT NOT NULL, reference_id TEXT UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL,
        action TEXT NOT NULL, target_id TEXT, details TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS announcements (
        id INTEGER PRIMARY KEY AUTOINCREMENT, author_id TEXT NOT NULL,
        title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS direct_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS direct_messages_pair_idx ON direct_messages(sender_id,recipient_id,id);
      CREATE INDEX IF NOT EXISTS direct_messages_recipient_idx ON direct_messages(recipient_id,sender_id,id);
    `);
  }

  async sign(value) {
    if (!this.env.AUTH_SECRET) throw new Error("AUTH_SECRET is not configured");
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(this.env.AUTH_SECRET), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
    return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
  }
  async verify(value, signature) {
    try {
      if (!this.env.AUTH_SECRET || typeof signature !== "string") return false;
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(this.env.AUTH_SECRET),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["verify"]
      );
      return await crypto.subtle.verify(
        "HMAC",
        key,
        fromB64url(signature),
        new TextEncoder().encode(value)
      );
    } catch { return false; }
  }
  async passwordHash(password, salt) {
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({name:"PBKDF2",salt:fromB64url(salt),iterations:310000,hash:"SHA-256"}, material, 256);
    return b64url(bits);
  }
  async issueSession(userId) {
    const expires = Date.now() + 7 * 86400000;
    const value = userId + "." + expires;
    return value + "." + await this.sign(value);
  }
  async currentUser(request) {
    const raw = (request.headers.get("cookie") || "").split(";").map(v=>v.trim()).find(v=>v.startsWith("vc_session="))?.slice(11);
    if (!raw) return null;
    const [id, expires, signature] = raw.split(".");
    if (!id || !expires || !signature || Number(expires) < Date.now()) return null;
    const value = id + "." + expires;
    if (!await this.verify(value, signature)) return null;
    const user = this.sql.exec("SELECT id,username,display_name,coins,role,banned FROM users WHERE id=?", id).toArray()[0];
    return user && !user.banned ? user : null;
  }
  cookie(session) {
    return "vc_session=" + session + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800";
  }
  async migrationEndpoint(request) {
    const secret = request.headers.get("x-vc-migration-secret") || "";
    if (!this.env.MIGRATION_EXPORT_SECRET ||
        !constantTimeEqual(secret, this.env.MIGRATION_EXPORT_SECRET)) {
      return json({ error: "دسترسی مهاجرت مجاز نیست." }, 403);
    }

    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) {
      return json({ error: "مبدأ درخواست معتبر نیست." }, 403);
    }

    const tables = ["users","groups","memberships","messages","wallet_ledger","admin_audit","announcements","direct_messages"];
    if (url.pathname === "/__migration/counts" && request.method === "GET") {
      const counts = {};
      for (const table of tables) {
        counts[table] = this.sql.exec("SELECT COUNT(*) AS n FROM " + table).toArray()[0].n;
      }
      return json({ version: 1, counts });
    }
    if (url.pathname !== "/__migration/export" || request.method !== "POST") {
      return json({ error: "مسیر مهاجرت پیدا نشد." }, 404);
    }
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      return json({ error: "نوع درخواست معتبر نیست." }, 415);
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "بدنه درخواست معتبر نیست." }, 400);
    }
    const table = body.table;
    if (!tables.includes(table)) return json({ error: "جدول انتخاب‌شده مجاز نیست." }, 400);

    const requestedLimit = body.limit === undefined ? 25 : Number(body.limit);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
      return json({ error: "اندازه صفحه معتبر نیست." }, 400);
    }
    const limit = Math.min(25, requestedLimit);
    const cursor = body.cursor ?? null;
    if (table === "memberships") {
      if (cursor !== null && (!cursor || typeof cursor !== "object" ||
          typeof cursor.group_id !== "string" || typeof cursor.user_id !== "string")) {
        return json({ error: "نشانگر صفحه‌بندی معتبر نیست." }, 400);
      }
    } else if (cursor !== null) {
      if (["users","groups"].includes(table)) {
        if (typeof cursor !== "string" || !cursor.length || cursor.length > 128) {
          return json({ error: "نشانگر صفحه‌بندی معتبر نیست." }, 400);
        }
      } else if (!Number.isSafeInteger(Number(cursor)) || Number(cursor) < 1) {
        return json({ error: "نشانگر صفحه‌بندی معتبر نیست." }, 400);
      }
    }

    let rows;
    if (table === "memberships") {
      rows = cursor
        ? this.sql.exec("SELECT * FROM memberships WHERE group_id>? OR (group_id=? AND user_id>?) ORDER BY group_id,user_id LIMIT ?", cursor.group_id, cursor.group_id, cursor.user_id, limit + 1).toArray()
        : this.sql.exec("SELECT * FROM memberships ORDER BY group_id,user_id LIMIT ?", limit + 1).toArray();
    } else if (["users","groups"].includes(table)) {
      rows = cursor
        ? this.sql.exec("SELECT * FROM " + table + " WHERE id>? ORDER BY id LIMIT ?", cursor, limit + 1).toArray()
        : this.sql.exec("SELECT * FROM " + table + " ORDER BY id LIMIT ?", limit + 1).toArray();
    } else {
      rows = cursor
        ? this.sql.exec("SELECT * FROM " + table + " WHERE id>? ORDER BY id LIMIT ?", Number(cursor), limit + 1).toArray()
        : this.sql.exec("SELECT * FROM " + table + " ORDER BY id LIMIT ?", limit + 1).toArray();
    }
    const hasMore = rows.length > limit;
    if (hasMore) rows = rows.slice(0, limit);
    let nextCursor = null;
    if (rows.length) {
      const last = rows[rows.length - 1];
      nextCursor = table === "memberships" ? { group_id: last.group_id, user_id: last.user_id } : last.id;
    }
    return json({ version: 1, table, rows, nextCursor, done: !hasMore });
  }

  async fetch(request) {
    const url = new URL(request.url), path = url.pathname;
    if (path.startsWith("/__migration/")) return this.migrationEndpoint(request);
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers:{ "access-control-allow-origin": url.origin, "access-control-allow-credentials":"true" }});
    if (path === "/register" && request.method === "POST") {
      if (!this.env.AUTH_SECRET) return json({error:"سرویس ورود هنوز پیکربندی نشده است."},503);
      const body = await request.json().catch(()=>null);
      const username = clean(body?.username,20), displayName = clean(body?.displayName || body?.username,24), password = body?.password;
      if (!/^[a-zA-Z0-9_]{3,20}$/.test(username) || typeof password !== "string" || password.length < 10 || password.length > 128)
        return json({error:"نام کاربری باید ۳ تا ۲۰ نویسه و رمز حداقل ۱۰ نویسه باشد."},400);
      const id = crypto.randomUUID(), salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
      const hash = await this.passwordHash(password,salt), now = Date.now();
      try {
        this.sql.exec("INSERT INTO users(id,username,display_name,password_salt,password_hash,created_at) VALUES(?,?,?,?,?,?)",id,username,displayName,salt,hash,now);
      } catch { return json({error:"این نام کاربری قبلاً ثبت شده است."},409); }
      const session = await this.issueSession(id);
      return json({user:{id,username,displayName,coins:500,role:"member"},ok:true},201,{ "set-cookie":this.cookie(session) });
    }
    if (path === "/login" && request.method === "POST") {
      if (!this.env.AUTH_SECRET) return json({error:"سرویس ورود هنوز پیکربندی نشده است."},503);
      const body = await request.json().catch(()=>null), username = clean(body?.username,20);
      const user = this.sql.exec("SELECT * FROM users WHERE username=? COLLATE NOCASE",username).toArray()[0];
      if (!user || user.banned || typeof body?.password !== "string") return json({error:"نام کاربری یا رمز عبور اشتباه است."},401);
      const hash = await this.passwordHash(body.password,user.password_salt);
      if (hash !== user.password_hash) return json({error:"نام کاربری یا رمز عبور اشتباه است."},401);
      const session = await this.issueSession(user.id);
      return new Response(JSON.stringify({ok:true,user:{id:user.id,username:user.username,displayName:user.display_name,coins:user.coins,role:user.role}}),{headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","set-cookie":this.cookie(session)}});
    }
    if (path === "/logout" && request.method === "POST") return new Response(JSON.stringify({ok:true}),{headers:{"content-type":"application/json","set-cookie":"vc_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0"}});
    if (path === "/owner/status" && request.method === "GET") {
      const initialized = this.sql.exec("SELECT COUNT(*) AS n FROM users WHERE role='owner'").toArray()[0].n > 0;
      return json({configured:!!this.env.OWNER_SETUP_SECRET,initialized});
    }
    const user = await this.currentUser(request);
    if (!user) return json({error:"برای ادامه وارد حساب کاربری شو."},401);

    const roleRank = { member: 0, moderator: 1, admin: 2, super_admin: 3, owner: 4 };
    const rank = roleRank[user.role] ?? 0;
    const audit = (action, targetId = null, details = "") => this.sql.exec(
      "INSERT INTO admin_audit(actor_id,action,target_id,details,created_at) VALUES(?,?,?,?,?)",
      user.id, action, targetId, clean(details, 300), Date.now()
    );
    const isAdmin = rank >= roleRank.admin;
    if (path === "/owner/bootstrap" && request.method === "POST") {
      const body = await request.json().catch(()=>null);
      if (!this.env.OWNER_SETUP_SECRET) return json({error:"راه‌اندازی Owner هنوز پیکربندی نشده است."},503);
      if (user.role === "owner") return json({error:"این حساب از قبل Owner است."},409);
      const ownerCount = this.sql.exec("SELECT COUNT(*) AS n FROM users WHERE role='owner'").toArray()[0].n;
      if (ownerCount > 0) return json({error:"Owner قبلاً راه‌اندازی شده است."},409);
      if (typeof body?.setupSecret !== "string" || body.setupSecret.length < 32 ||
          !constantTimeEqual(body.setupSecret, this.env.OWNER_SETUP_SECRET)) {
        return json({error:"کلید راه‌اندازی معتبر نیست."},403);
      }
      this.sql.exec("UPDATE users SET role='owner' WHERE id=?", user.id);
      audit("owner_bootstrap", user.id, "Initial owner assigned");
      return json({ok:true,role:"owner"});
    }
    if (path === "/me" && request.method === "GET") return json({user});
    if (path === "/admin/overview" && request.method === "GET") {
      if (!isAdmin) return json({error:"دسترسی مدیریتی لازم است."},403);
      const counts = this.sql.exec("SELECT COUNT(*) AS users, SUM(CASE WHEN banned=1 THEN 1 ELSE 0 END) AS banned FROM users").toArray()[0];
      const groups = this.sql.exec("SELECT COUNT(*) AS total FROM groups").toArray()[0].total;
      const messages = this.sql.exec("SELECT COUNT(*) AS total FROM messages").toArray()[0].total;
      const recent = this.sql.exec("SELECT action,details,created_at FROM admin_audit ORDER BY id DESC LIMIT 12").toArray();
      return json({stats:{users:counts.users,banned:counts.banned||0,groups,messages},recent});
    }
    if (path === "/admin/users" && request.method === "GET") {
      if (rank < roleRank.moderator) return json({error:"دسترسی مدیریتی لازم است."},403);
      const q = clean(url.searchParams.get("q"),40);
      const users = q
        ? this.sql.exec("SELECT id,username,display_name,coins,role,banned,created_at FROM users WHERE username LIKE ? OR display_name LIKE ? ORDER BY created_at DESC LIMIT 60","%"+q+"%","%"+q+"%").toArray()
        : this.sql.exec("SELECT id,username,display_name,coins,role,banned,created_at FROM users ORDER BY created_at DESC LIMIT 60").toArray();
      return json({users});
    }
    const banMatch = path.match(/^\/admin\/users\/([a-f0-9-]{36})\/(ban|unban)$/i);
    if (banMatch && request.method === "POST") {
      if (rank < roleRank.moderator) return json({error:"دسترسی مدیریتی لازم است."},403);
      const targetId = banMatch[1], action = banMatch[2];
      if (targetId === user.id) return json({error:"نمی‌توانی حساب خودت را مسدود کنی."},400);
      const target = this.sql.exec("SELECT id,role,banned FROM users WHERE id=?",targetId).toArray()[0];
      if (!target) return json({error:"کاربر پیدا نشد."},404);
      const targetRank = roleRank[target.role] ?? 0;
      if (target.role === "owner" || targetRank >= rank) return json({error:"اجازهٔ تغییر وضعیت این مدیر را نداری."},403);
      if (action === "ban") {
        const body = await request.json().catch(()=>null);
        const reason = clean(body?.reason || "No reason provided",160);
        this.sql.exec("UPDATE users SET banned=1 WHERE id=?",targetId);
        audit("user_banned",targetId,reason);
      } else {
        this.sql.exec("UPDATE users SET banned=0 WHERE id=?",targetId);
        audit("user_unbanned",targetId,"");
      }
      return json({ok:true,banned:action==="ban"});
    }
    const roleMatch = path.match(/^\/admin\/users\/([a-f0-9-]{36})\/role$/i);
    if (roleMatch && request.method === "POST") {
      if (rank < roleRank.super_admin) return json({error:"فقط Owner و Super Admin می‌توانند نقش تغییر دهند."},403);
      const targetId = roleMatch[1], body = await request.json().catch(()=>null);
      const nextRole = body?.role;
      if (!["member","moderator","admin","super_admin"].includes(nextRole)) return json({error:"نقش انتخاب‌شده معتبر نیست."},400);
      if (targetId === user.id) return json({error:"نمی‌توانی نقش خودت را تغییر دهی."},400);
      const target = this.sql.exec("SELECT id,role FROM users WHERE id=?",targetId).toArray()[0];
      if (!target) return json({error:"کاربر پیدا نشد."},404);
      const targetRank = roleRank[target.role] ?? 0, nextRank = roleRank[nextRole];
      if (target.role === "owner" || targetRank >= rank || nextRank >= rank) return json({error:"اجازهٔ این تغییر نقش را نداری."},403);
      this.sql.exec("UPDATE users SET role=? WHERE id=?",nextRole,targetId);
      audit("role_changed",targetId,target.role+" -> "+nextRole);
      return json({ok:true,role:nextRole});
    }
    if (path === "/admin/announcements" && request.method === "GET") {
      if (rank < roleRank.moderator) return json({error:"دسترسی مدیریتی لازم است."},403);
      return json({announcements:this.sql.exec("SELECT id,title,body,created_at FROM announcements ORDER BY id DESC LIMIT 30").toArray()});
    }
    if (path === "/admin/announcements" && request.method === "POST") {
      if (!isAdmin) return json({error:"فقط Admin و بالاتر می‌توانند اعلان منتشر کنند."},403);
      const body = await request.json().catch(()=>null), title = clean(body?.title,80), announcement = clean(body?.body,500);
      if (title.length < 3 || announcement.length < 3) return json({error:"عنوان و متن اعلان باید حداقل ۳ نویسه باشند."},400);
      this.sql.exec("INSERT INTO announcements(author_id,title,body,created_at) VALUES(?,?,?,?)",user.id,title,announcement,Date.now());
      audit("announcement_created",null,title);
      return json({ok:true},201);
    }
    if (path === "/groups" && request.method === "GET") {
      const q = clean(url.searchParams.get("q"),40);
      const rows = q ? this.sql.exec("SELECT id,name,description,owner_id,created_at FROM groups WHERE visibility='public' AND (id=? OR name LIKE ?) ORDER BY created_at DESC LIMIT 30",q,"%"+q+"%").toArray()
        : this.sql.exec("SELECT id,name,description,owner_id,created_at FROM groups WHERE visibility='public' ORDER BY created_at DESC LIMIT 30").toArray();
      return json({groups:rows});
    }
    if (path === "/groups" && request.method === "POST") {
      const body = await request.json().catch(()=>null), name = clean(body?.name,32), description = clean(body?.description,160);
      if (name.length < 3) return json({error:"نام گروه باید حداقل ۳ نویسه باشد."},400);
      const groupId = Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b%32]).join("");
      const now = Date.now();
      let created = false;
      try {
        created = this.ctx.storage.transactionSync(() => {
          const wallet = this.sql.exec("SELECT coins FROM users WHERE id=?",user.id).toArray()[0];
          if (!wallet || wallet.coins < 250) return false;
          this.sql.exec("UPDATE users SET coins=coins-250 WHERE id=?",user.id);
          this.sql.exec("INSERT INTO groups(id,name,description,owner_id,created_at) VALUES(?,?,?,?,?)",groupId,name,description,user.id,now);
          this.sql.exec("INSERT INTO memberships(group_id,user_id,role,joined_at) VALUES(?,?,?,?)",groupId,user.id,"owner",now);
          this.sql.exec("INSERT INTO wallet_ledger(user_id,delta,reason,reference_id,created_at) VALUES(?,?,?,?,?)",user.id,-250,"group_creation:"+groupId,"group:"+groupId,now);
          return true;
        });
      } catch { return json({error:"ساخت گروه انجام نشد؛ دوباره تلاش کن."},500); }
      if (!created) return json({error:"برای ساخت گروه به ۲۵۰ سکه نیاز داری."},402);
      return json({group:{id:groupId,name,description},coins:user.coins-250},201);
    }
    const groupMatch = path.match(/^\/groups\/([A-Z0-9]{8})$/);
    if (groupMatch && request.method === "GET") {
      const group = this.sql.exec("SELECT id,name,description,owner_id,created_at FROM groups WHERE id=?",groupMatch[1]).toArray()[0];
      if (!group) return json({error:"گروه پیدا نشد."},404);
      const member = this.sql.exec("SELECT role FROM memberships WHERE group_id=? AND user_id=?",group.id,user.id).toArray()[0];
      return json({group,membership:member||null});
    }
    const joinMatch = path.match(/^\/groups\/([A-Z0-9]{8})\/join$/);
    if (joinMatch && request.method === "POST") {
      const group = this.sql.exec("SELECT id FROM groups WHERE id=? AND visibility='public'",joinMatch[1]).toArray()[0];
      if (!group) return json({error:"گروه پیدا نشد."},404);
      this.sql.exec("INSERT OR IGNORE INTO memberships(group_id,user_id,role,joined_at) VALUES(?,?,?,?)",group.id,user.id,"member",Date.now());
      return json({ok:true});
    }
    if (path === "/people" && request.method === "GET") {
      const q = clean(url.searchParams.get("q"),40);
      const people = q
        ? this.sql.exec("SELECT id,username,display_name FROM users WHERE id<>? AND banned=0 AND (username LIKE ? OR display_name LIKE ?) ORDER BY created_at DESC LIMIT 25",user.id,"%"+q+"%","%"+q+"%").toArray()
        : this.sql.exec("SELECT id,username,display_name FROM users WHERE id<>? AND banned=0 ORDER BY created_at DESC LIMIT 15",user.id).toArray();
      return json({people});
    }
    if (path === "/dm/conversations" && request.method === "GET") {
      const contacts = this.sql.exec(`SELECT u.id,u.username,u.display_name,
        (SELECT body FROM direct_messages d WHERE (d.sender_id=u.id AND d.recipient_id=?) OR (d.sender_id=? AND d.recipient_id=u.id) ORDER BY d.id DESC LIMIT 1) AS last_message,
        (SELECT created_at FROM direct_messages d WHERE (d.sender_id=u.id AND d.recipient_id=?) OR (d.sender_id=? AND d.recipient_id=u.id) ORDER BY d.id DESC LIMIT 1) AS last_at
        FROM users u WHERE u.id IN (
          SELECT recipient_id FROM direct_messages WHERE sender_id=?
          UNION SELECT sender_id FROM direct_messages WHERE recipient_id=?
        ) AND u.banned=0 ORDER BY last_at DESC LIMIT 40`,user.id,user.id,user.id,user.id,user.id,user.id).toArray();
      return json({conversations:contacts});
    }
    const dmMatch = path.match(/^\/dm\/([a-f0-9-]{36})\/messages$/i);
    if (dmMatch) {
      const recipientId = dmMatch[1];
      if (recipientId === user.id) return json({error:"نمی‌توانی به خودت پیام بدهی."},400);
      const recipient = this.sql.exec("SELECT id FROM users WHERE id=? AND banned=0",recipientId).toArray()[0];
      if (!recipient) return json({error:"این کاربر پیدا نشد یا در دسترس نیست."},404);
      if (request.method === "GET") {
        const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
        const messages = this.sql.exec("SELECT id,sender_id,recipient_id,body,created_at FROM direct_messages WHERE ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?)) AND id<? ORDER BY id DESC LIMIT 50",user.id,recipientId,recipientId,user.id,before).toArray().reverse();
        return json({messages});
      }
      if (request.method === "POST") {
        const body = await request.json().catch(()=>null), message = clean(body?.message,1000);
        if (!message) return json({error:"پیام خالی است."},400);
        const recent = this.sql.exec("SELECT COUNT(*) AS n FROM direct_messages WHERE sender_id=? AND created_at>?",user.id,Date.now()-10000).toArray()[0].n;
        if (recent >= 8) return json({error:"کمی آهسته‌تر پیام بفرست."},429);
        this.sql.exec("INSERT INTO direct_messages(sender_id,recipient_id,body,created_at) VALUES(?,?,?,?)",user.id,recipientId,message,Date.now());
        return json({ok:true},201);
      }
    }
    const groupChat = path.match(/^\/groups\/([A-Z0-9]{8})\/messages$/);
    if (groupChat) {
      const groupId = groupChat[1];
      if (!this.sql.exec("SELECT 1 FROM memberships WHERE group_id=? AND user_id=?",groupId,user.id).toArray().length) return json({error:"فقط اعضای گروه به چت دسترسی دارند."},403);
      if (request.method === "GET") {
        const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
        return json({messages:this.sql.exec("SELECT id,sender_id,body,created_at FROM messages WHERE scope='group' AND scope_id=? AND id<? ORDER BY id DESC LIMIT 50",groupId,before).toArray().reverse()});
      }
      if (request.method === "POST") {
        const body = await request.json().catch(()=>null), message = clean(body?.message,500);
        if (!message) return json({error:"پیام خالی است."},400);
        const recent = this.sql.exec("SELECT COUNT(*) AS n FROM messages WHERE sender_id=? AND created_at>?",user.id,Date.now()-10000).toArray()[0].n;
        if (recent >= 8) return json({error:"کمی آهسته‌تر پیام بفرست."},429);
        this.sql.exec("INSERT INTO messages(scope,scope_id,sender_id,body,created_at) VALUES('group',?,?,?,?)",groupId,user.id,message,Date.now());
        return json({ok:true});
      }
    }
    return json({error:"مسیر پیدا نشد."},404);
  }
}
