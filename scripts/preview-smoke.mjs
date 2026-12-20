import assert from "node:assert/strict";

const base = process.env.PREVIEW_BASE_URL || "https://victoria-club-preview.victoria-club.workers.dev";
const runId = String(process.env.GITHUB_RUN_ID || Date.now()).replace(/[^0-9]/g, "").slice(-12);
const username = ("vcsmoke" + runId).slice(0, 20);
let primaryCookie = "";
let peerCookie = "";
let peerUsername = "";
const password = "Preview-Smoke-" + runId + "!";
const headers = { "content-type": "application/json", origin: base };
let cookie = "";
const toB64url = bytes => Buffer.from(bytes).toString("base64url");
async function derivePasswordKey(password, salt) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: Buffer.from(salt, "base64url"), iterations: 310000, hash: "SHA-256"
  }, material, 256);
  return toB64url(new Uint8Array(bits));
}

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

try {
const health = await request("/health", { authenticated: false });
assert.equal(health.response.status, 200, JSON.stringify(health.payload));
assert.equal(health.payload.status, "ok");
const databaseHealth = await request("/api/db/health", { authenticated: false });
assert.equal(databaseHealth.response.status, 200, JSON.stringify(databaseHealth.payload));
assert.equal(databaseHealth.payload.database, "d1");

const passwordSalt = toB64url(crypto.getRandomValues(new Uint8Array(16)));
const passwordKey = await derivePasswordKey(password, passwordSalt);
// Cloudflare deployments can take a few seconds to reach every edge location.
let authReady = false;
for (let attempt = 0; attempt < 15; attempt++) {
  const probe = await request("/api/social/challenge?username=" + encodeURIComponent(username), {
    authenticated: false
  });
  if (probe.response.status === 200 && probe.payload.iterations === 310000 && probe.payload.salt) {
    authReady = true;
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 2000));
}
assert.ok(authReady, "Preview edge did not serve the new password challenge flow in time.");

const registration = await request("/api/social/register", {
  method: "POST", authenticated: false,
  body: { username, passwordSalt, passwordKey, displayName: "Preview Smoke" }
});
primaryCookie = cookie;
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

// Create a second isolated account and verify the direct-message flow.
primaryCookie = cookie;
cookie = "";
peerUsername = ("vcpeer" + runId).slice(0, 20);
const peerSalt = toB64url(crypto.getRandomValues(new Uint8Array(16)));
const peerKey = await derivePasswordKey(password + "-peer", peerSalt);
const peerChallenge = await request("/api/social/challenge?username=" + encodeURIComponent(peerUsername), { authenticated: false });
assert.equal(peerChallenge.response.status, 200, JSON.stringify(peerChallenge.payload));
const peerRegistration = await request("/api/social/register", {
  method: "POST", authenticated: false,
  body: { username: peerUsername, passwordSalt: peerSalt, passwordKey: peerKey, displayName: "Smoke Peer" }
});
peerCookie = cookie;
cookie = primaryCookie;
assert.equal(peerRegistration.response.status, 201, JSON.stringify(peerRegistration.payload));
const peerId = peerRegistration.payload.user.id;
const dmSent = await request("/api/social/dm/" + encodeURIComponent(peerId) + "/messages", {
  method: "POST", body: { message: "Preview direct message " + runId }
});
assert.equal(dmSent.response.status, 201, JSON.stringify(dmSent.payload));
const dmRead = await request("/api/social/dm/" + encodeURIComponent(peerId) + "/messages");
assert.equal(dmRead.response.status, 200, JSON.stringify(dmRead.payload));
assert.ok(dmRead.payload.messages.some(m => m.body.includes(runId)));
const conversations = await request("/api/social/dm/conversations");
assert.equal(conversations.response.status, 200, JSON.stringify(conversations.payload));
assert.ok(conversations.payload.conversations.some(c => c.id === peerId));

const wallet = await request("/api/social/me");
assert.equal(wallet.response.status, 200, JSON.stringify(wallet.payload));
assert.equal(wallet.payload.user.coins, 250);

await request("/api/auth/logout", { method: "POST" });
cookie = "";
const challenge = await request("/api/social/challenge?username=" + encodeURIComponent(username), {
  authenticated: false
});
assert.equal(challenge.response.status, 200, JSON.stringify(challenge.payload));
const loginKey = await derivePasswordKey(password, challenge.payload.salt);
const login = await request("/api/social/login", {
  method: "POST", authenticated: false, body: { username, passwordKey: loginKey }
});
assert.equal(login.response.status, 200, JSON.stringify(login.payload));
assert.ok(cookie, "login did not issue a session cookie");

console.log(JSON.stringify({
  ok: true, username, groupId,
  checks: ["health", "D1 health", "register", "session", "me", "group creation", "250 coin debit", "owner membership", "send message", "read message", "wallet balance", "direct message send/read", "DM conversations", "logout", "login"]
}, null, 2));
} finally {
  if (cookie || primaryCookie || peerCookie) {
    cookie = cookie || peerCookie || primaryCookie;
    let cleanup = await request("/api/social/__smoke_cleanup", {
      method: "POST", body: { peerUsername: peerUsername || ("vcpeer" + runId).slice(0, 20) }
    });
    if (cleanup.response.status !== 200 && peerCookie && cookie !== peerCookie) {
      cookie = peerCookie;
      cleanup = await request("/api/social/__smoke_cleanup", {
        method: "POST", body: { peerUsername: peerUsername || ("vcpeer" + runId).slice(0, 20) }
      });
    }
    assert.equal(cleanup.response.status, 200, "Preview smoke cleanup failed: " + JSON.stringify(cleanup.payload));
  }
}
