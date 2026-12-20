import assert from "node:assert/strict";

const base = process.env.PREVIEW_BASE_URL || "https://victoria-club-preview.victoria-club.workers.dev";
const runId = String(process.env.GITHUB_RUN_ID || Date.now()).replace(/[^0-9]/g, "").slice(-12);
const username = ("vcsmoke" + runId).slice(0, 20);
const password = "Preview-Smoke-" + runId + "!";
const headers = { "content-type": "application/json", origin: base };
let cookie = "";

async function request(path, { method = "GET", body, authenticated = true } = {}) {
  const h = { ...headers };
  if (authenticated && cookie) h.cookie = cookie;
  const response = await fetch(base + path, {
    method, headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const setCookie = response.headers.get("set-cookie") || "";
  const session = setCookie.match(/vc_d1_session=[^;]+/);
  if (session) cookie = session[0];
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

const registration = await request("/api/auth/register", {
  method: "POST", authenticated: false,
  body: { username, password, displayName: "Preview Smoke" }
});
assert.equal(registration.response.status, 201, JSON.stringify(registration.payload));
assert.equal(registration.payload.user.coins, 500);
assert.ok(cookie, "registration did not issue a session cookie");

const me = await request("/api/auth/me");
assert.equal(me.response.status, 200, JSON.stringify(me.payload));
assert.equal(me.payload.user.username, username);

const created = await request("/api/social/groups", {
  method: "POST",
  body: { name: "Smoke " + runId.slice(-8), description: "Automated preview integration check" }
});
assert.equal(created.response.status, 201, JSON.stringify(created.payload));
assert.equal(created.payload.coins, 250);
const groupId = created.payload.group.id;
assert.match(groupId, /^[A-Z0-9]{8}$/);

const group = await request("/api/social/groups/" + groupId);
assert.equal(group.response.status, 200, JSON.stringify(group.payload));
assert.equal(group.payload.membership.role, "owner");

const sent = await request("/api/social/groups/" + groupId + "/messages", {
  method: "POST", body: { message: "Preview integration smoke " + runId }
});
assert.equal(sent.response.status, 200, JSON.stringify(sent.payload));

const messages = await request("/api/social/groups/" + groupId + "/messages");
assert.equal(messages.response.status, 200, JSON.stringify(messages.payload));
assert.ok(messages.payload.messages.some(m => m.body.includes(runId)));

const wallet = await request("/api/social/me");
assert.equal(wallet.response.status, 200, JSON.stringify(wallet.payload));
assert.equal(wallet.payload.user.coins, 250);

await request("/api/auth/logout", { method: "POST" });
cookie = "";
const login = await request("/api/auth/login", {
  method: "POST", authenticated: false, body: { username, password }
});
assert.equal(login.response.status, 200, JSON.stringify(login.payload));
assert.ok(cookie, "login did not issue a session cookie");

console.log(JSON.stringify({
  ok: true, username, groupId,
  checks: ["register", "session", "me", "group creation", "250 coin debit", "owner membership", "send message", "read message", "wallet balance", "logout", "login"]
}, null, 2));
