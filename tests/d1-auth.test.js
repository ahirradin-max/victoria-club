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
