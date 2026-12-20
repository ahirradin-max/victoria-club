import test from "node:test";
import assert from "node:assert/strict";
import { handleD1Social } from "../src/d1-social.js";

const req=(path,method="GET",headers={})=>new Request("https://preview.example/api/social"+path,{method,headers:{cookie:"vc_d1_session=test-session",...headers}});
test("D1 social service fails closed without database",async()=>{
 const r=await handleD1Social(req("/groups"),{},"/groups");
 assert.equal(r.status,503);
});
test("legacy social registration path delegates to the single D1 auth authority",async()=>{
 const r=await handleD1Social(req("/register","POST",{"content-type":"application/json"}),{DB:{}},"/register");
 assert.equal(r.status,400);
});
test("D1 social routes reject requests without a valid D1 session",async()=>{
 const DB={prepare(sql){return {bind(){return this;},async first(){return null;}};}};
 const r=await handleD1Social(req("/groups"),{DB},"/groups");
 assert.equal(r.status,401);
});
test("D1 social /me returns normalized public user data from the D1 session",async()=>{
 const user={id:"u-1",username:"Ahir_19",display_name:"اهیر",coins:500,role:"member",banned:0,status:"active"};
 const DB={prepare(sql){return {bind(){return this;},async first(){return sql.includes("vc_sessions")?user:null;}};}};
 const r=await handleD1Social(req("/me"),{DB},"/me");
 assert.equal(r.status,200);
 assert.deepEqual((await r.json()).user,{id:"u-1",username:"Ahir_19",display_name:"اهیر",coins:500,role:"member",banned:0});
});
test("D1 social unknown paths return 404 after authentication",async()=>{
 const user={id:"u-1",username:"Ahir_19",display_name:"اهیر",coins:500,role:"member",banned:0,status:"active"};
 const DB={prepare(sql){return {bind(){return this;},async first(){return sql.includes("vc_sessions")?user:null;}};}};
 const r=await handleD1Social(req("/not-a-route"),{DB},"/not-a-route");
 assert.equal(r.status,404);
});
