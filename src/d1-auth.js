export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
});

const clean = (value, max = 40) => typeof value === "string"
  ? value.trim().replace(/[<>\u0000-\u001f]/g, "").slice(0, max)
  : "";

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

const fromB64url = value => Uint8Array.from(
  atob(value.replace(/-/g, "+").replace(/_/g, "/")),
  c => c.charCodeAt(0)
);

async function sha256(value) {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function passwordHash(passwordKey, serverSalt) {
  // The browser performs the legacy-compatible 310,000-round derivation.
  // Workers then apply a second, bounded 100,000-round PBKDF2 layer.
  const material = await crypto.subtle.importKey("raw", fromB64url(passwordKey), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: fromB64url(serverSalt), iterations: 100000, hash: "SHA-256"
  }, material, 256);
  return b64url(bits);
}

function validB64url(value, byteLength) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try { return fromB64url(value).length === byteLength; } catch { return false; }
}

export function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = new TextEncoder().encode(left), b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const cookie = token => "vc_d1_session=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800";
const clearCookie = "vc_d1_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";

function getToken(request) {
  return (request.headers.get("cookie") || "").split(";").map(v => v.trim())
    .find(v => v.startsWith("vc_d1_session="))?.slice("vc_d1_session=".length) || "";
}

export async function getD1User(request, env) {
  const token = getToken(request);
  if (!token || token.length > 128 || !env.DB) return null;
  const tokenHash = await sha256(token);
  const now = Date.now();
  const row = await env.DB.prepare(`
    SELECT u.id,u.username,u.display_name,u.coins,u.role,u.banned,u.status,s.id AS session_id
    FROM vc_sessions s JOIN vc_users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>? LIMIT 1
  `).bind(tokenHash, now).first();
  if (!row || row.banned || row.status !== "active") return null;
  return row;
}

function requestIsSameOrigin(request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

async function issueSession(env, userId) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256(token);
  const now = Date.now(), expires = now + 7 * 86400000;
  await env.DB.prepare("INSERT INTO vc_sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)")
    .bind(crypto.randomUUID(), userId, tokenHash, expires, now).run();
  return token;
}

function publicUser(user) {
  return { id: user.id, username: user.username, displayName: user.display_name, coins: user.coins, role: user.role };
}

export async function handleD1Auth(request, env, path) {
  if (!env.DB) return json({ error: "پایگاه داده در محیط Preview در دسترس نیست." }, 503);
  if (!["/register", "/login", "/logout", "/me", "/challenge"].includes(path)) return null;

  if (path === "/challenge" && request.method === "GET") {
    const username = clean(new URL(request.url).searchParams.get("username"), 20);
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return json({ error: "نام کاربری نامعتبر است." }, 400);
    const user = await env.DB.prepare("SELECT password_salt FROM vc_users WHERE username=? COLLATE NOCASE LIMIT 1").bind(username).first();
    const salt = user?.password_salt || b64url(crypto.getRandomValues(new Uint8Array(16)));
    return json({ salt, algorithm: "PBKDF2-SHA256", iterations: 310000 });
  }

  if (path === "/me" && request.method === "GET") {
    const user = await getD1User(request, env);
    return user ? json({ user: publicUser(user), ok: true }) : json({ error: "برای ادامه وارد حساب کاربری شو." }, 401);
  }

  if (path === "/logout" && request.method === "POST") {
    if (!requestIsSameOrigin(request)) return json({ error: "مبدأ درخواست معتبر نیست." }, 403);
    const token = getToken(request);
    if (token) await env.DB.prepare("DELETE FROM vc_sessions WHERE token_hash=?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": clearCookie });
  }

  if ((path === "/register" || path === "/login") && request.method === "POST") {
    if (!requestIsSameOrigin(request)) return json({ error: "مبدأ درخواست معتبر نیست." }, 403);
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      return json({ error: "نوع درخواست معتبر نیست." }, 415);
    }
    const body = await request.json().catch(() => null);
    const username = clean(body?.username, 20);
    const passwordKey = body?.passwordKey;
    const clientSalt = body?.passwordSalt;

    if (path === "/register") {
      const displayName = clean(body?.displayName || username, 24);
      if (!/^[a-zA-Z0-9_]{3,20}$/.test(username) ||
          !validB64url(passwordKey, 32) || !validB64url(clientSalt, 16) ||
          displayName.length < 2) {
        return json({ error: "اطلاعات ثبت‌نام معتبر نیست." }, 400);
      }
      const id = crypto.randomUUID(), serverSalt = b64url(crypto.getRandomValues(new Uint8Array(16)));
      const hash = await passwordHash(passwordKey, serverSalt), now = Date.now();
      const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
      const tokenHash = await sha256(token);
      const expires = now + 7 * 86400000;
      try {
        // Keep account creation, opening balance, and first session atomic.
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO vc_users(id,username,display_name,password_salt,password_hash,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?)`).bind(id, username, displayName, clientSalt, passwordKey, now, now),
          env.DB.prepare(`INSERT INTO vc_wallet_ledger(user_id,delta,reason,reference_id,created_at)
            VALUES(?,?,?,?,?)`).bind(id, 500, "initial_balance", "signup:" + id, now),
          env.DB.prepare("INSERT INTO vc_sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)")
            .bind(crypto.randomUUID(), id, tokenHash, expires, now),
          env.DB.prepare("INSERT INTO vc_password_verifiers(user_id,server_salt,verifier_hash,created_at) VALUES(?,?,?,?)")
            .bind(id, serverSalt, hash, now)
        ]);
      } catch (error) {
        const message = String(error?.message || "");
        if (/unique|constraint/i.test(message)) return json({ error: "این نام کاربری قبلاً ثبت شده است." }, 409);
        return json({ error: "ثبت‌نام موقتاً با مشکل پایگاه داده روبه‌رو شد." }, 503);
      }
      return json({ user: { id, username, displayName, coins: 500, role: "member" }, ok: true }, 201, { "set-cookie": cookie(token) });
    }

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username) || !validB64url(passwordKey, 32)) {
      return json({ error: "نام کاربری یا رمز عبور اشتباه است." }, 401);
    }
    const user = await env.DB.prepare("SELECT * FROM vc_users WHERE username=? COLLATE NOCASE LIMIT 1").bind(username).first();
    if (!user || user.banned || user.status !== "active") return json({ error: "نام کاربری یا رمز عبور اشتباه است." }, 401);
    const verifier = await env.DB.prepare("SELECT server_salt,verifier_hash FROM vc_password_verifiers WHERE user_id=?").bind(user.id).first();
    if (!verifier || !validB64url(verifier.server_salt, 16)) return json({ error: "نام کاربری یا رمز عبور اشتباه است." }, 401);
    const computed = await passwordHash(passwordKey, verifier.server_salt);
    if (!constantTimeEqual(computed, verifier.verifier_hash)) return json({ error: "نام کاربری یا رمز عبور اشتباه است." }, 401);
    const token = await issueSession(env, user.id);
    return json({ user: publicUser(user), ok: true }, 200, { "set-cookie": cookie(token) });
  }

  return json({ error: "روش درخواست پشتیبانی نمی‌شود." }, 405, { allow: path === "/me" ? "GET" : "POST" });
}
