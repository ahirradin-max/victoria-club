import test from "node:test";
import assert from "node:assert/strict";
import { buildLegacyImportPage, LEGACY_IMPORT_ORDER, importLegacyPage, legacyPasswordVerifier, legacyWalletExpectedBalance } from "../src/d1-import.js";

const user = {id:"u1",username:"member_1",display_name:"Member",password_salt:Buffer.alloc(16,5).toString("base64url"),password_hash:Buffer.alloc(32,7).toString("base64url"),coins:500,role:"member",banned:0,created_at:10};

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
 const material=await crypto.subtle.importKey("raw",Buffer.from(user.password_hash,"base64url"),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt:Buffer.from(a.serverSalt,"base64url"),iterations:100000,hash:"SHA-256"},material,256);
 assert.equal(a.verifierHash,Buffer.from(bits).toString("base64url"));
});


test("rejects malformed legacy password salts and hashes before importing",()=>{
  assert.throws(()=>buildLegacyImportPage("users",[{...user,password_salt:"not-base64!"}]),/Invalid row/);
  assert.throws(()=>buildLegacyImportPage("users",[{...user,password_hash:"short"}]),/Invalid row/);
});

test("imports a user with a wrapped verifier and accepts an identical retry",async()=>{
  const users=new Map(),verifiers=new Map();
  const statement=(sql,values=[])=>({
    sql,values,
    bind(...next){return statement(sql,next);},
    async first(){
      if(sql.includes("FROM vc_users"))return users.get(values[0])||null;
      if(sql.includes("FROM vc_password_verifiers"))return verifiers.get(values[0])||null;
      return null;
    }
  });
  const DB={
    prepare(sql){return statement(sql);},
    async batch(statements){
      return statements.map(s=>{
        if(s.sql.startsWith("INSERT INTO vc_users")){
          const cols=s.sql.match(/\(([^)]+)\)/)[1].split(",");
          const row=Object.fromEntries(cols.map((col,i)=>[col,s.values[i]]));
          if(users.has(row.id))return {meta:{changes:0}};
          if([...users.values()].some(existing=>existing.username.toLowerCase()===row.username.toLowerCase()))throw new Error("unique username constraint");
          users.set(row.id,row);
          return {meta:{changes:1}};
        }
        if(s.sql.startsWith("INSERT INTO vc_password_verifiers")){
          const [userId,serverSalt,verifierHash]=s.values;
          if(verifiers.has(userId))return {meta:{changes:0}};
          verifiers.set(userId,{server_salt:serverSalt,verifier_hash:verifierHash});
          return {meta:{changes:1}};
        }
        throw new Error("unexpected SQL in importer test");
      });
    }
  };
  const first=await importLegacyPage({DB},"users",[user]);
  assert.deepEqual(first,{table:"users",received:1,inserted:1,alreadyPresent:0,verifiersInserted:1});
  const expected=await legacyPasswordVerifier(user);
  assert.equal(users.get(user.id).password_hash,expected.verifierHash);
  assert.notEqual(users.get(user.id).password_hash,user.password_hash);
  assert.deepEqual(verifiers.get(user.id),{server_salt:expected.serverSalt,verifier_hash:expected.verifierHash});
  const retry=await importLegacyPage({DB},"users",[user]);
  assert.deepEqual(retry,{table:"users",received:1,inserted:0,alreadyPresent:1,verifiersInserted:0});
});


test("reconciles legacy wallets from the implicit 500-coin opening balance",()=>{
  assert.equal(legacyWalletExpectedBalance([{delta:-250},{delta:75}]),325);
  assert.equal(legacyWalletExpectedBalance([]),500);
  assert.throws(()=>legacyWalletExpectedBalance([{delta:"-250"}]),/Invalid legacy wallet delta/);
  assert.throws(()=>legacyWalletExpectedBalance([{delta:-501}]),/cannot be negative/);
});
