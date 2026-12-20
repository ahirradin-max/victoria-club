import test from "node:test";
import assert from "node:assert/strict";
import { handleD1Auth } from "../src/d1-auth.js";
import { legacyPasswordVerifier } from "../src/d1-import.js";

const request = (path, method = "POST", headers = {}, body) =>
  new Request("https://preview.example/api/auth" + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body })
  });

test("auth routes fail closed when D1 binding is absent", async () => {
  const response = await handleD1Auth(request("/login"), {}, "/login");
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /پایگاه داده/);
});

test("unknown auth path is not handled by D1 auth module", async () => {
  const response = await handleD1Auth(request("/forgot-password"), { DB: {} }, "/forgot-password");
  assert.equal(response, null);
});

test("state-changing auth request rejects a foreign Origin", async () => {
  const response = await handleD1Auth(
    request("/login", "POST", { origin: "https://attacker.example", "content-type": "application/json" }, "{}"),
    { DB: {} },
    "/login"
  );
  assert.equal(response.status, 403);
});

test("register and login reject non-JSON content types", async () => {
  for (const path of ["/register", "/login"]) {
    const response = await handleD1Auth(request(path, "POST", { "content-type": "text/plain" }, "{}"), { DB: {} }, path);
    assert.equal(response.status, 415);
  }
});

test("auth endpoints reject unsupported methods", async () => {
  const response = await handleD1Auth(request("/login", "GET"), { DB: {} }, "/login");
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});


test("registration accepts Persian display names while keeping usernames English-only", async () => {
  const batches = [];
  const passwordKey = Buffer.alloc(32, 7).toString("base64url");
  const passwordSalt = Buffer.alloc(16, 5).toString("base64url");
  const DB = {
    prepare(sql) {
      return { sql, bind(...values) { return { sql, values }; } };
    },
    async batch(statements) { batches.push(statements); return []; }
  };
  const response = await handleD1Auth(
    request("/register", "POST", { "content-type": "application/json" },
      JSON.stringify({ username: "Ahir_19", displayName: "اهیر ویکتوریا", passwordKey, passwordSalt })),
    { DB },
    "/register"
  );
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.user.username, "Ahir_19");
  assert.equal(payload.user.displayName, "اهیر ویکتوریا");
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 4);
  assert.equal(batches[0][0].values[2], "اهیر ویکتوریا");
  assert.equal(batches[0][0].values[3], passwordSalt);
  const verifier = batches[0][3].values;
  assert.equal(batches[0][0].values[4], verifier[2]);
  assert.notEqual(batches[0][0].values[4], passwordKey);
  const material = await crypto.subtle.importKey("raw", Buffer.from(passwordKey, "base64url"), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: Buffer.from(verifier[1], "base64url"), iterations: 100000, hash: "SHA-256" }, material, 256);
  assert.equal(verifier[2], Buffer.from(bits).toString("base64url"));
  assert.match(response.headers.get("set-cookie"), /^vc_d1_session=/);
});

test("registration rejects Persian usernames", async () => {
  const DB = { prepare() { throw new Error("DB should not be queried"); } };
  const response = await handleD1Auth(
    request("/register", "POST", { "content-type": "application/json" },
      JSON.stringify({ username: "اهیر", displayName: "اهیر", password: "a-secure-test-password" })),
    { DB },
    "/register"
  );
  assert.equal(response.status, 400);
});

test("challenge returns the legacy-compatible client salt without revealing the verifier", async () => {
  const salt = Buffer.alloc(16, 9).toString("base64url");
  const DB = { prepare() { return { bind() { return this; }, async first() { return { password_salt: salt }; } }; } };
  const response = await handleD1Auth(request("/challenge?username=Ahir_19", "GET"), { DB }, "/challenge");
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.salt, salt);
  assert.equal(payload.iterations, 310000);
  assert.equal("password_hash" in payload, false);
});


test("imported legacy password verifier authenticates with the original password key", async () => {
  const password = "legacy-preview-password";
  const salt = Buffer.alloc(16, 11);
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" }, material, 256);
  const passwordKey = Buffer.from(bits).toString("base64url");
  const user = { id: "legacy-user-1", username: "Legacy_1", display_name: "Legacy", password_salt: salt.toString("base64url"), password_hash: passwordKey, coins: 500, role: "member", banned: 0, status: "active" };
  const importedVerifier = await legacyPasswordVerifier({ id: user.id, password_hash: user.password_hash });
  let sessionIssued = false;
  const DB = {
    prepare(sql) {
      return {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (sql.includes("FROM vc_users")) return user;
          if (sql.includes("FROM vc_password_verifiers")) return { server_salt: importedVerifier.serverSalt, verifier_hash: importedVerifier.verifierHash };
          return null;
        },
        async run() { if (sql.includes("INSERT INTO vc_sessions")) sessionIssued = true; return { meta: { changes: 1 } }; }
      };
    }
  };
  const response = await handleD1Auth(
    request("/login", "POST", { "content-type": "application/json" }, JSON.stringify({ username: user.username, passwordKey })),
    { DB },
    "/login"
  );
  assert.equal(response.status, 200);
  assert.equal(sessionIssued, true);
  assert.match(response.headers.get("set-cookie"), /^vc_d1_session=/);
});
