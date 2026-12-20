import { pbkdf2Sync } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { handleD1Auth } from "../src/d1-auth.js";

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
  const DB = {
    prepare(sql) {
      return {
        bind(...values) { return { sql, values }; }
      };
    },
    async batch(statements) { batches.push(statements); return []; }
  };
  const response = await handleD1Auth(
    request("/register", "POST", { "content-type": "application/json" },
      JSON.stringify({ username: "Ahir_19", displayName: "اهیر ویکتوریا", password: "a-secure-test-password" })),
    { DB },
    "/register"
  );
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.equal(payload.user.username, "Ahir_19");
  assert.equal(payload.user.displayName, "اهیر ویکتوریا");
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 3);
  assert.equal(batches[0][0].values[2], "اهیر ویکتوریا");
  assert.equal(
    batches[0][0].values[4],
    pbkdf2Sync("a-secure-test-password", Buffer.from(batches[0][0].values[3], "base64url"), 310000, 32, "sha256").toString("base64url")
  );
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
