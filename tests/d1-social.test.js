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

test("D1 social join rejects cross-origin state changes",async()=>{
 const user={id:"u-1",username:"member",display_name:"Member",coins:500,role:"member",banned:0,status:"active"};
 let groupLookup=false;
 const DB={prepare(sql){return {bind(){return this;},async first(){if(sql.includes("vc_sessions"))return user;if(sql.includes("vc_groups")){groupLookup=true;return {id:"ABCDEFGH"};}return null;}};}};
 const request=req("/groups/ABCDEFGH/join","POST",{origin:"https://attacker.example","host":"preview.example"});
 const response=await handleD1Social(request,{DB},"/groups/ABCDEFGH/join");
 assert.equal(response.status,403);
 assert.equal(groupLookup,false);
});
test("D1 social moderation rejects cross-origin state changes",async()=>{
 const user={id:"admin-1",username:"admin",display_name:"Admin",coins:500,role:"admin",banned:0,status:"active"};
 let targetLookup=false;
 const DB={prepare(sql){return {bind(){return this;},async first(){if(sql.includes("vc_sessions"))return user;if(sql.includes("FROM vc_users WHERE id")){targetLookup=true;return {id:"123e4567-e89b-12d3-a456-426614174000",role:"member"};}return null;}};}};
 const request=req("/admin/users/123e4567-e89b-12d3-a456-426614174000/ban","POST",{origin:"https://attacker.example"});
 const response=await handleD1Social(request,{DB},"/admin/users/123e4567-e89b-12d3-a456-426614174000/ban");
 assert.equal(response.status,403);
 assert.equal(targetLookup,false);
});

test("super admin cannot grant an equal or higher role",async()=>{
 const actor={id:"admin-1",username:"root",display_name:"Root",coins:500,role:"super_admin",banned:0,status:"active"};
 let updated=false;
 const DB={prepare(sql){return {bind(){return this;},async first(){if(sql.includes("vc_sessions"))return actor;if(sql.includes("FROM vc_users WHERE id"))return {id:"123e4567-e89b-12d3-a456-426614174000",role:"member"};return null;},async run(){updated=true;return {meta:{changes:1}};}};}};
 const request=req("/admin/users/123e4567-e89b-12d3-a456-426614174000/role","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({role:"super_admin"});
 const response=await handleD1Social(request,{DB},"/admin/users/123e4567-e89b-12d3-a456-426614174000/role");
 assert.equal(response.status,403);
 assert.equal(updated,false);
});
test("owner may grant super admin but not owner through role endpoint",async()=>{
 const actor={id:"owner-1",username:"owner",display_name:"Owner",coins:500,role:"owner",banned:0,status:"active"};
 let assigned=null;
 const DB={prepare(sql){return {sql,bind(...values){this.values=values;return this;},async first(){if(sql.includes("vc_sessions"))return actor;if(sql.includes("FROM vc_users WHERE id"))return {id:"123e4567-e89b-12d3-a456-426614174000",role:"member"};return null;},async run(){if(sql.startsWith("UPDATE vc_users"))assigned=this.values?.[0];return {meta:{changes:1}};}};}};
 const request=req("/admin/users/123e4567-e89b-12d3-a456-426614174000/role","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({role:"super_admin"});
 const response=await handleD1Social(request,{DB},"/admin/users/123e4567-e89b-12d3-a456-426614174000/role");
 assert.equal(response.status,200);
 assert.equal(assigned,"super_admin");
});

test("private group details are hidden from non-members",async()=>{
 const user={id:"u-1",username:"member",display_name:"Member",coins:500,role:"member",banned:0,status:"active"};
 let groupRead=false;
 const DB={prepare(sql){return {sql,bind(){return this;},async first(){
  if(sql.includes("FROM vc_sessions"))return user;
  if(sql.includes("FROM vc_groups")){groupRead=true;return {id:"ABCDEFGH",name:"Private",description:"secret",owner_id:"u-2",visibility:"private",created_at:1};}
  if(sql.includes("FROM vc_memberships"))return null;
  return null;
 }};}};
 const response=await handleD1Social(req("/groups/ABCDEFGH"),{DB},"/groups/ABCDEFGH");
 assert.equal(response.status,403);
 assert.equal(groupRead,true);
});
test("private group details remain visible to members",async()=>{
 const user={id:"u-1",username:"member",display_name:"Member",coins:500,role:"member",banned:0,status:"active"};
 const DB={prepare(sql){return {sql,bind(){return this;},async first(){
  if(sql.includes("FROM vc_sessions"))return user;
  if(sql.includes("FROM vc_groups"))return {id:"ABCDEFGH",name:"Private",description:"secret",owner_id:"u-2",visibility:"private",created_at:1};
  if(sql.includes("FROM vc_memberships"))return {role:"member"};
  return null;
 }};}};
 const response=await handleD1Social(req("/groups/ABCDEFGH"),{DB},"/groups/ABCDEFGH");
 assert.equal(response.status,200);
 assert.equal((await response.json()).group.visibility,"private");
});


test("D1 direct messages can be sent and read by the conversation participant",async()=>{
 const actor={id:"u-1",username:"sender",display_name:"Sender",coins:500,role:"member",banned:0,status:"active"};
 const recipientId="123e4567-e89b-12d3-a456-426614174000";
 let inserted=null;
 const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
  async first(){if(sql.includes("vc_sessions"))return actor;if(sql.includes("SELECT id FROM vc_users"))return {id:recipientId,banned:0};return null;},
  async all(){if(sql.includes("FROM vc_direct_messages")&&sql.includes("id<?"))return {results:[{id:7,sender_id:actor.id,recipient_id:recipientId,body:"hello dm",created_at:10}]};return {results:[]};},
  async run(){if(sql.includes("INSERT INTO vc_direct_messages"))inserted=this.values;return {meta:{changes:1}};}
 };}};
 const send=req("/dm/"+recipientId+"/messages","POST",{"content-type":"application/json",origin:"https://preview.example"});
 send.json=async()=>({message:"hello dm"});
 const sent=await handleD1Social(send,{DB},"/dm/"+recipientId+"/messages");
 assert.equal(sent.status,201);
 assert.deepEqual(inserted,[actor.id,recipientId,"hello dm",inserted?.[3]]);
 const read=await handleD1Social(req("/dm/"+recipientId+"/messages"),{DB},"/dm/"+recipientId+"/messages");
 assert.equal(read.status,200);
 assert.equal((await read.json()).messages[0].body,"hello dm");
});

test("D1 direct messages reject self-messaging",async()=>{
 const actor={id:"123e4567-e89b-12d3-a456-426614174001",username:"sender",display_name:"Sender",coins:500,role:"member",banned:0,status:"active"};
 const DB={prepare(sql){return {bind(){return this;},async first(){return sql.includes("vc_sessions")?actor:null;}};}};
 const response=await handleD1Social(req("/dm/"+actor.id+"/messages","POST"),{DB},"/dm/"+actor.id+"/messages");
 assert.equal(response.status,400);
});

test("D1 direct messages reject unavailable or banned recipients",async()=>{
 const actor={id:"u-1",username:"sender",display_name:"Sender",coins:500,role:"member",banned:0,status:"active"};
 const DB={prepare(sql){return {bind(){return this;},async first(){if(sql.includes("vc_sessions"))return actor;if(sql.includes("SELECT id FROM vc_users"))return null;return null;}};}};
 const response=await handleD1Social(req("/dm/123e4567-e89b-12d3-a456-426614174000/messages","POST"),{DB},"/dm/123e4567-e89b-12d3-a456-426614174000/messages");
 assert.equal(response.status,404);
});


test("Preview smoke cleanup deletes only the authenticated run-scoped smoke accounts",async()=>{
 const actor={id:"123e4567-e89b-12d3-a456-426614174001",username:"vcsmoke123456",display_name:"Smoke",coins:250,role:"member",banned:0,status:"active"};
 const peer={id:"123e4567-e89b-12d3-a456-426614174002"};
 let statements=[];
 const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},async first(){if(sql.includes("vc_sessions"))return actor;if(sql.includes("SELECT id FROM vc_users WHERE username"))return peer;return null;}};},async batch(items){statements=items;return items.map(()=>({meta:{changes:1}}));}};
 const request=req("/__smoke_cleanup","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({peerUsername:"vcpeer123456"});
 const response=await handleD1Social(request,{DB,PREVIEW_SMOKE_CLEANUP_ENABLED:"true"},"/__smoke_cleanup");
 assert.equal(response.status,200);
 assert.equal(statements.length,10);
 assert.deepEqual(statements[0].values,[actor.id,peer.id,actor.id,peer.id]);
 assert.deepEqual(statements[9].values,[actor.id,peer.id]);
});

test("Preview smoke cleanup refuses ordinary accounts",async()=>{
 const actor={id:"u-1",username:"ordinary-user",display_name:"User",coins:500,role:"member",banned:0,status:"active"};
 let batchCalled=false;
 const DB={prepare(sql){return {bind(){return this;},async first(){return sql.includes("vc_sessions")?actor:null;}};},async batch(){batchCalled=true;}};
 const request=req("/__smoke_cleanup","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({peerUsername:"vcpeer123456"});
 const response=await handleD1Social(request,{DB,PREVIEW_SMOKE_CLEANUP_ENABLED:"true"},"/__smoke_cleanup");
 assert.equal(response.status,403);
 assert.equal(batchCalled,false);
});


test("Owner bootstrap promotes only the first eligible account with the configured secret",async()=>{
 const actor={id:"owner-candidate",username:"candidate",display_name:"Candidate",coins:500,role:"member",banned:0,status:"active"};
 const calls=[];
 const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
  async first(){return sql.includes("vc_sessions")?actor:null;},
  async run(){calls.push({sql,values:this.values});return {meta:{changes:1}};}
 };}};
 const request=req("/owner/bootstrap","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({setupSecret:"preview-owner-secret-which-is-long-enough"});
 const response=await handleD1Social(request,{DB,OWNER_SETUP_SECRET:"preview-owner-secret-which-is-long-enough"},"/owner/bootstrap");
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,role:"owner"});
 assert.equal(calls.length,2);
 assert.match(calls[0].sql,/UPDATE vc_users SET role='owner'/);
 assert.match(calls[1].sql,/INSERT INTO vc_admin_audit/);
});

test("Owner bootstrap rejects an incorrect secret without database writes",async()=>{
 const actor={id:"owner-candidate",username:"candidate",display_name:"Candidate",coins:500,role:"member",banned:0,status:"active"};
 let writes=0;
 const DB={prepare(sql){return {bind(){return this;},async first(){return sql.includes("vc_sessions")?actor:null;},async run(){writes++;return {meta:{changes:1}};}};}};
 const request=req("/owner/bootstrap","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({setupSecret:"wrong-secret-value-that-is-long-enough"});
 const response=await handleD1Social(request,{DB,OWNER_SETUP_SECRET:"right-secret-value-that-is-long-enough"},"/owner/bootstrap");
 assert.equal(response.status,403);
 assert.equal(writes,0);
});

test("D1 group chat enforces the per-user message rate limit",async()=>{
 const actor={id:"member-1",username:"member",display_name:"Member",coins:500,role:"member",banned:0,status:"active"};
 let inserted=false;
 const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
  async first(){if(sql.includes("vc_sessions"))return actor;if(sql.includes("vc_memberships"))return {ok:1};if(sql.includes("COUNT(*) n"))return {n:8};return null;},
  async run(){inserted=true;return {meta:{changes:1}};}
 };}};
 const request=req("/groups/ABCDEFGH/messages","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({message:"rate-limit test"});
 const response=await handleD1Social(request,{DB},"/groups/ABCDEFGH/messages");
 assert.equal(response.status,429);
 assert.equal(inserted,false);
});

test("D1 admin announcement requires an admin and records an audit event",async()=>{
 const actor={id:"admin-1",username:"admin",display_name:"Admin",coins:500,role:"admin",banned:0,status:"active"};
 const calls=[];
 const DB={prepare(sql){return {sql,values:[],bind(...values){this.values=values;return this;},
  async first(){return sql.includes("vc_sessions")?actor:null;},
  async run(){calls.push({sql,values:this.values});return {meta:{changes:1}};}
 };}};
 const request=req("/admin/announcements","POST",{"content-type":"application/json",origin:"https://preview.example"});
 request.json=async()=>({title:"Service notice",body:"Preview maintenance notice"});
 const response=await handleD1Social(request,{DB},"/admin/announcements");
 assert.equal(response.status,201);
 assert.equal(calls.length,2);
 assert.match(calls[0].sql,/INSERT INTO vc_announcements/);
 assert.match(calls[1].sql,/INSERT INTO vc_admin_audit/);
 assert.deepEqual(calls[0].values.slice(0,3),[actor.id,"Service notice","Preview maintenance notice"]);
});
