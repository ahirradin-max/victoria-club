import test from "node:test";
import assert from "node:assert/strict";
import { buildLegacyImportPage, LEGACY_IMPORT_ORDER, importLegacyPage, legacyPasswordVerifier } from "../src/d1-import.js";

const user = {id:"u1",username:"member_1",display_name:"Member",password_salt:"c2FsdA",password_hash:Buffer.alloc(32,7).toString("base64url"),coins:500,role:"member",banned:0,created_at:10};

test("import order respects user and group dependencies",()=>{
  assert.deepEqual(LEGACY_IMPORT_ORDER,["users","groups","memberships","messages","wallet_ledger","admin_audit","announcements","direct_messages"]);
});
test("maps legacy users without copying sessions and preserves password hashes",()=>{
  const page=buildLegacyImportPage("users",[user]);
  assert.equal(page.target,"vc_users");
  assert.equal(page.rows[0].password_hash,user.password_hash);
  assert.equal(page.rows[0].status,"active");
  assert.equal(page.rows[0].updated_at,user.created_at);
  assert.equal("session" in page.rows[0],false);
});
test("rejects unknown tables, oversized pages, invalid roles and duplicate keys",()=>{
  assert.throws(()=>buildLegacyImportPage("vc_sessions",[]),/Unsupported/);
  assert.throws(()=>buildLegacyImportPage("users",Array(26).fill(user)),/25/);
  assert.throws(()=>buildLegacyImportPage("users",[{...user,role:"root"}]),/Invalid row/);
  assert.throws(()=>buildLegacyImportPage("users",[user,user]),/Duplicate primary key/);
});
test("preserves explicit ledger IDs and nullable references",()=>{
  const row={id:91,user_id:"u1",delta:-250,reason:"group_creation:G1",reference_id:"group:G1",created_at:20};
  const page=buildLegacyImportPage("wallet_ledger",[row]);
  assert.equal(page.rows[0].id,91);
  assert.equal(page.rows[0].reference_id,row.reference_id);
});
test("requires D1 binding and refuses malformed rows before writes",async()=>{
  await assert.rejects(()=>importLegacyPage({}, "users",[user]),/D1 binding/);
  const DB={prepare(){throw new Error("should not write");},batch(){throw new Error("should not write");}};
  await assert.rejects(()=>importLegacyPage({DB},"users",[{...user,role:"invalid"}]),/Invalid row/);
});
test("empty pages are no-ops",async()=>{
  const result=await importLegacyPage({DB:{prepare(){},batch(){}}},"users",[]);
  assert.deepEqual(result,{table:"users",received:0,inserted:0,alreadyPresent:0});
});

test("normalizes nullable legacy group descriptions and enforces D1 balance bounds",()=>{
 const group={id:"GROUP001",name:"Test group",description:null,owner_id:"u1",visibility:"public",created_at:10};
 const page=buildLegacyImportPage("groups",[group]);
 assert.equal(page.rows[0].description,"");
 assert.throws(()=>buildLegacyImportPage("users",[{...user,coins:-1}]),/Invalid row/);
});
test("rejects content exceeding D1 schema limits before writing",()=>{
 const announcement={id:1,author_id:"u1",title:"x".repeat(81),body:"valid body",created_at:10};
 assert.throws(()=>buildLegacyImportPage("announcements",[announcement]),/Invalid row/);
});

test("legacy password hashes get a deterministic Workers-compatible verifier", async()=>{
 const a=await legacyPasswordVerifier(user);
 const b=await legacyPasswordVerifier(user);
 assert.deepEqual(a,b);
 assert.equal(Buffer.from(a.serverSalt,"base64url").length,16);
 const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(user.password_hash),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt:Buffer.from(a.serverSalt,"base64url"),iterations:100000,hash:"SHA-256"},material,256);
 assert.equal(a.verifierHash,Buffer.from(bits).toString("base64url"));
});
