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
primaryCookie = cookie;


const roomCreated = await request("/api/rooms", {
  method: "POST",
  authenticated: false,
  body: { name: "Preview Host", playerId: "host-" + runId }
});
assert.equal(roomCreated.response.status, 201, JSON.stringify(roomCreated.payload));
const roomCode = roomCreated.payload.code;
assert.match(roomCode, /^[A-Z0-9]{6}$/);

function connectPlayer(name, playerId) {
  const socket = new WebSocket(base.replace(/^https:/, "wss:").replace(/^http:/, "ws:") +
    "/ws/" + roomCode + "?name=" + encodeURIComponent(name) + "&playerId=" + encodeURIComponent(playerId));
  const queue = [];
  const waiters = [];
  socket.addEventListener("message", event => {
    const data = JSON.parse(String(event.data));
    const waiter = waiters.findIndex(w => w(data));
    if (waiter >= 0) waiters.splice(waiter, 1)[0].resolve(data);
    else queue.push(data);
  });
  const waitFor = (predicate, timeout = 10000) => {
    const existing = queue.findIndex(predicate);
    if (existing >= 0) return Promise.resolve(queue.splice(existing, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.findIndex(w => w.predicate === predicate);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error("Timed out waiting for game socket message"));
      }, timeout);
      const waiter = data => predicate(data);
      waiter.predicate = predicate;
      waiter.resolve = data => { clearTimeout(timer); resolve(data); };
      waiters.push(waiter);
    });
  };
  return { socket, waitFor };
}
const host = connectPlayer("Preview Host", "host-" + runId);
await new Promise((resolve, reject) => {
  host.socket.addEventListener("open", resolve, { once: true });
  host.socket.addEventListener("error", reject, { once: true });
});
await host.waitFor(m => m.type === "ready");
const guest = connectPlayer("Preview Guest", "guest-" + runId);
await new Promise((resolve, reject) => {
  guest.socket.addEventListener("open", resolve, { once: true });
  guest.socket.addEventListener("error", reject, { once: true });
});
await guest.waitFor(m => m.type === "ready");
let requestNumber = 0;
async function gameCommand(client, event, payload = {}) {
  const requestId = "smoke-" + (++requestNumber);
  const ack = client.waitFor(m => m.type === "ack" && m.requestId === requestId);
  client.socket.send(JSON.stringify({ event, payload, requestId }));
  const result = await ack;
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}
await gameCommand(host, "game:start");
await gameCommand(host, "game:move", { index: 0 });
await gameCommand(guest, "game:move", { index: 3 });
await gameCommand(host, "game:move", { index: 1 });
await gameCommand(guest, "game:move", { index: 4 });
await gameCommand(host, "game:move", { index: 2 });
const finished = await host.waitFor(m => m.type === "event" && m.event === "room:update" && m.room?.status === "finished");
assert.equal(finished.room.winner, "host-" + runId);
assert.deepEqual(finished.room.board.slice(0, 3), ["X", "X", "X"]);
host.socket.close();
guest.socket.close();


assert.ok(process.env.OWNER_SETUP_SECRET && process.env.OWNER_SETUP_SECRET.length >= 32,
  "Preview workflow must provide a temporary Owner setup secret");
cookie = primaryCookie;
const ownerBootstrap = await request("/api/social/owner/bootstrap", {
  method: "POST", body: { setupSecret: process.env.OWNER_SETUP_SECRET }
});
assert.equal(ownerBootstrap.response.status, 200, JSON.stringify(ownerBootstrap.payload));
assert.equal(ownerBootstrap.payload.role, "owner");
const ownerStatus = await request("/api/social/owner/status", { authenticated: false });
assert.equal(ownerStatus.response.status, 200, JSON.stringify(ownerStatus.payload));
assert.equal(ownerStatus.payload.initialized, true);
const adminOverview = await request("/api/social/admin/overview");
assert.equal(adminOverview.response.status, 200, JSON.stringify(adminOverview.payload));
assert.ok(adminOverview.payload.stats.users >= 2);
const adminUsers = await request("/api/social/admin/users");
assert.equal(adminUsers.response.status, 200, JSON.stringify(adminUsers.payload));
assert.ok(adminUsers.payload.users.some(u => u.id === peerId));
const banPeer = await request("/api/social/admin/users/" + encodeURIComponent(peerId) + "/ban", { method: "POST" });
assert.equal(banPeer.response.status, 200, JSON.stringify(banPeer.payload));
cookie = peerCookie;
const bannedMe = await request("/api/social/me");
assert.equal(bannedMe.response.status, 401, JSON.stringify(bannedMe.payload));
cookie = primaryCookie;
const unbanPeer = await request("/api/social/admin/users/" + encodeURIComponent(peerId) + "/unban", { method: "POST" });
assert.equal(unbanPeer.response.status, 200, JSON.stringify(unbanPeer.payload));
cookie = "";
const peerLogin = await request("/api/social/login", {
  method: "POST", authenticated: false, body: { username: peerUsername, passwordKey: peerKey }
});
assert.equal(peerLogin.response.status, 200, JSON.stringify(peerLogin.payload));
peerCookie = cookie;
cookie = primaryCookie;
const grantRole = await request("/api/social/admin/users/" + encodeURIComponent(peerId) + "/role", {
  method: "POST", body: { role: "super_admin" }
});
assert.equal(grantRole.response.status, 200, JSON.stringify(grantRole.payload));
const announcement = await request("/api/social/admin/announcements", {
  method: "POST", body: { title: "Preview admin smoke", body: "Temporary integration test announcement" }
});
assert.equal(announcement.response.status, 201, JSON.stringify(announcement.payload));
const announcements = await request("/api/social/admin/announcements");
assert.equal(announcements.response.status, 200, JSON.stringify(announcements.payload));
assert.ok(announcements.payload.announcements.some(a => a.title === "Preview admin smoke"));

console.log(JSON.stringify({
  ok: true, username, groupId,
  checks: ["health", "D1 health", "register", "session", "me", "group creation", "250 coin debit", "owner membership", "send message", "read message", "wallet balance", "direct message send/read", "DM conversations", "logout", "login", "room creation", "two-player WebSocket join", "game start", "alternating moves", "win detection", "Owner bootstrap", "admin overview", "admin user list", "ban and unban", "role assignment", "announcement publish/read"]
}, null, 2));
} finally {
  const cleanupSessions = [primaryCookie, peerCookie].filter(Boolean);
  const seen = new Set();
  for (const session of cleanupSessions) {
    if (seen.has(session)) continue;
    seen.add(session);
    cookie = session;
    const cleanup = await request("/api/social/__smoke_cleanup", { method: "POST" });
    assert.equal(cleanup.response.status, 200, "Preview smoke cleanup failed: " + JSON.stringify(cleanup.payload));
  }
}
