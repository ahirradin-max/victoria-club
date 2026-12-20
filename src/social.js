import { DurableObject } from "cloudflare:workers";

const json = (data, status = 200, extraHeaders = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders }
});
const clean = (v, max = 40) => typeof v === "string" ? v.trim().replace(/[<>\u0000-\u001f]/g, "").slice(0, max) : "";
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
  async fetch(request) {
    const url = new URL(request.url), path = url.pathname;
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
    const user = await this.currentUser(request);
    if (!user) return json({error:"برای ادامه وارد حساب کاربری شو."},401);
    if (path === "/me" && request.method === "GET") return json({user});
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
