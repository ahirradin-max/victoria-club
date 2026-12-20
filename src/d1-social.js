import { json, getD1User, constantTimeEqual, handleD1Auth } from "./d1-auth.js";

const clean = (v, n=40) => typeof v === "string" ? v.trim().replace(/[<>\u0000-\u001f]/g,"").slice(0,n) : "";
const ranks = {member:0,moderator:1,admin:2,super_admin:3,owner:4};
const out = (data,status=200,headers={}) => json(data,status,headers);
const allow = methods => out({error:"روش درخواست پشتیبانی نمی‌شود."},405,{allow:methods});
const originOK = req => !req.headers.get("origin") || req.headers.get("origin") === new URL(req.url).origin;
const body = async req => req.headers.get("content-type")?.toLowerCase().includes("application/json") ? req.json().catch(()=>null) : null;
const audit = (env,actor,action,target=null,details="") => env.DB.prepare(
 "INSERT INTO vc_admin_audit(actor_id,action,target_id,details,created_at) VALUES(?,?,?,?,?)"
).bind(actor,action,target,clean(details,300),Date.now()).run();
const randomGroup = () => Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>"ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b%32]).join("");
async function rateLimited(env,table,userId) {
 if (!["vc_messages","vc_direct_messages"].includes(table)) throw new Error("invalid table");
 const r=await env.DB.prepare(`SELECT COUNT(*) n FROM ${table} WHERE sender_id=? AND created_at>?`).bind(userId,Date.now()-10000).first();
 return Number(r?.n||0)>=8;
}

/** D1-backed Social API. Mounted by the Worker when D1_SOCIAL_ENABLED=true. */
export async function handleD1Social(request,env,path) {
 if(!env.DB) return out({error:"پایگاه داده در دسترس نیست."},503);
 const url=new URL(request.url);
 if(["/register","/login","/logout","/challenge"].includes(path)) return handleD1Auth(request,env,path);
 if(path==="/owner/status"){if(request.method!=="GET")return allow("GET");const r=await env.DB.prepare("SELECT COUNT(*) n FROM vc_users WHERE role='owner'").first();return out({configured:!!env.OWNER_SETUP_SECRET,initialized:Number(r?.n||0)>0});}
 const user=await getD1User(request,env);
 if(!user)return out({error:"برای ادامه وارد حساب کاربری شو."},401);
 const rank=ranks[user.role]??0, admin=rank>=2, uid=user.id;
 if(path==="/__smoke_cleanup"){
  if(env.PREVIEW_SMOKE_CLEANUP_ENABLED!=="true")return out({error:"مسیر پیدا نشد."},404);
  if(request.method!=="POST")return allow("POST");
  if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);
  const match=user.username.match(/^vc(smoke|peer)(\d{1,12})$/);
  if(!match)return out({error:"این حساب برای پاک‌سازی آزمایشی مجاز نیست."},403);
  const b=await body(request),expectedPeer="vcpeer"+match[2],expectedPrimary="vcsmoke"+match[2];
  if(b?.peerUsername!==expectedPeer)return out({error:"شناسه حساب آزمایشی معتبر نیست."},400);
  const otherUsername=user.username===expectedPrimary?expectedPeer:expectedPrimary;
  const other=await env.DB.prepare("SELECT id FROM vc_users WHERE username=? COLLATE NOCASE").bind(otherUsername).first();
  const ids=[uid,other?.id||uid];
  await env.DB.batch([
   env.DB.prepare("DELETE FROM vc_direct_messages WHERE sender_id IN (?,?) OR recipient_id IN (?,?)").bind(...ids,...ids),
   env.DB.prepare("DELETE FROM vc_messages WHERE sender_id IN (?,?)").bind(...ids),
   env.DB.prepare("DELETE FROM vc_memberships WHERE user_id IN (?,?) OR group_id IN (SELECT id FROM vc_groups WHERE owner_id IN (?,?))").bind(...ids,...ids),
   env.DB.prepare("DELETE FROM vc_groups WHERE owner_id IN (?,?)").bind(...ids),
   env.DB.prepare("DELETE FROM vc_wallet_ledger WHERE user_id IN (?,?)").bind(...ids),
   env.DB.prepare("DELETE FROM vc_sessions WHERE user_id IN (?,?)").bind(...ids),
   env.DB.prepare("DELETE FROM vc_password_verifiers WHERE user_id IN (?,?)").bind(...ids),
   env.DB.prepare("DELETE FROM vc_admin_audit WHERE actor_id IN (?,?) OR target_id IN (?,?)").bind(...ids,...ids),
   env.DB.prepare("DELETE FROM vc_announcements WHERE author_id IN (?,?)").bind(...ids),
   env.DB.prepare("DELETE FROM vc_users WHERE id IN (?,?)").bind(...ids)
  ]);
  return out({ok:true,cleaned:true});
 }
 if(path==="/me"){if(request.method!=="GET")return allow("GET");return out({user:{id:uid,username:user.username,display_name:user.display_name,coins:user.coins,role:user.role,banned:user.banned}});}
 if(path==="/owner/bootstrap"){
  if(request.method!=="POST")return allow("POST");if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);
  const b=await body(request);if(!env.OWNER_SETUP_SECRET)return out({error:"راه‌اندازی Owner پیکربندی نشده است."},503);
  if(user.role==="owner")return out({error:"این حساب از قبل Owner است."},409);
  if(typeof b?.setupSecret!=="string"||b.setupSecret.length<32||!constantTimeEqual(b.setupSecret,env.OWNER_SETUP_SECRET))return out({error:"کلید راه‌اندازی معتبر نیست."},403);
  const r=await env.DB.prepare("UPDATE vc_users SET role='owner',updated_at=? WHERE id=? AND NOT EXISTS(SELECT 1 FROM vc_users WHERE role='owner')").bind(Date.now(),uid).run();
  if(!r.meta?.changes)return out({error:"Owner قبلاً راه‌اندازی شده است."},409);await audit(env,uid,"owner_bootstrap",uid);return out({ok:true,role:"owner"});
 }
 if(path==="/admin/overview"){
  if(request.method!=="GET")return allow("GET");if(!admin)return out({error:"دسترسی مدیریتی لازم است."},403);
  const [u,g,m,a]=await Promise.all([env.DB.prepare("SELECT COUNT(*) users,SUM(banned=1) banned FROM vc_users").first(),env.DB.prepare("SELECT COUNT(*) total FROM vc_groups").first(),env.DB.prepare("SELECT COUNT(*) total FROM vc_messages").first(),env.DB.prepare("SELECT action,details,created_at FROM vc_admin_audit ORDER BY id DESC LIMIT 12").all()]);
  return out({stats:{users:u.users,banned:u.banned||0,groups:g.total,messages:m.total},recent:a.results||[]});
 }
 if(path==="/admin/users"){
  if(request.method!=="GET")return allow("GET");if(rank<1)return out({error:"دسترسی مدیریتی لازم است."},403);
  const q=clean(url.searchParams.get("q"),40),r=q?await env.DB.prepare("SELECT id,username,display_name,coins,role,banned,created_at FROM vc_users WHERE username LIKE ? OR display_name LIKE ? ORDER BY created_at DESC LIMIT 60").bind("%"+q+"%","%"+q+"%").all():await env.DB.prepare("SELECT id,username,display_name,coins,role,banned,created_at FROM vc_users ORDER BY created_at DESC LIMIT 60").all();
  return out({users:r.results||[]});
 }
 const mod=path.match(/^\/admin\/users\/([a-f0-9-]{36})\/(ban|unban|role)$/i);
 if(mod){
  if(request.method!=="POST")return allow("POST");if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);const [,targetId,action]=mod,target=await env.DB.prepare("SELECT id,role FROM vc_users WHERE id=?").bind(targetId).first();
  if(!target)return out({error:"کاربر پیدا نشد."},404);const tr=ranks[target.role]??0;
  if(targetId===uid||tr>=rank)return out({error:"امکان تغییر این کاربر را نداری."},403);
  if(action==="role"){if(rank<3)return out({error:"دسترسی کافی نیست."},403);const b=await body(request),role=b?.role;if(!["member","moderator","admin","super_admin"].includes(role))return out({error:"نقش نامعتبر است."},400);if((ranks[role]??99)>=rank)return out({error:"نمی‌توانی نقشی هم‌سطح یا بالاتر از خودت اعطا کنی."},403);await env.DB.prepare("UPDATE vc_users SET role=?,updated_at=? WHERE id=?").bind(role,Date.now(),targetId).run();await audit(env,uid,"role_changed",targetId,role);return out({ok:true,role});}
  if(rank<1)return out({error:"دسترسی مدیریتی لازم است."},403);const banned=action==="ban"?1:0;await env.DB.prepare("UPDATE vc_users SET banned=?,status=?,updated_at=? WHERE id=?").bind(banned,banned?"suspended":"active",Date.now(),targetId).run();if(banned)await env.DB.prepare("DELETE FROM vc_sessions WHERE user_id=?").bind(targetId).run();await audit(env,uid,banned?"user_banned":"user_unbanned",targetId);return out({ok:true,banned:!!banned});
 }
 if(path==="/admin/announcements"){
  if(request.method==="GET"){if(rank<1)return out({error:"دسترسی مدیریتی لازم است."},403);const r=await env.DB.prepare("SELECT id,title,body,created_at FROM vc_announcements ORDER BY id DESC LIMIT 30").all();return out({announcements:r.results||[]});}
  if(request.method==="POST"){if(!admin)return out({error:"دسترسی مدیریتی لازم است."},403);if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);const b=await body(request),title=clean(b?.title,80),text=clean(b?.body,500);if(title.length<3||text.length<3)return out({error:"عنوان و متن اعلان باید حداقل ۳ نویسه باشند."},400);await env.DB.prepare("INSERT INTO vc_announcements(author_id,title,body,created_at) VALUES(?,?,?,?)").bind(uid,title,text,Date.now()).run();await audit(env,uid,"announcement_created",null,title);return out({ok:true},201);}return allow("GET, POST");
 }
 if(path==="/groups"){
  if(request.method==="GET"){const q=clean(url.searchParams.get("q"),40),r=q?await env.DB.prepare("SELECT id,name,description,owner_id,created_at FROM vc_groups WHERE visibility='public' AND (id=? OR name LIKE ?) ORDER BY created_at DESC LIMIT 30").bind(q,"%"+q+"%").all():await env.DB.prepare("SELECT id,name,description,owner_id,created_at FROM vc_groups WHERE visibility='public' ORDER BY created_at DESC LIMIT 30").all();return out({groups:r.results||[]});}
  if(request.method==="POST"){if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);const b=await body(request),name=clean(b?.name,32),description=clean(b?.description,160);if(name.length<3)return out({error:"نام گروه باید حداقل ۳ نویسه باشد."},400);const id=randomGroup(),now=Date.now();
   const r=await env.DB.batch([env.DB.prepare("UPDATE vc_users SET coins=coins-250,updated_at=? WHERE id=? AND coins>=250").bind(now,uid),env.DB.prepare("INSERT INTO vc_groups(id,name,description,owner_id,created_at) SELECT ?,?,?,?,? WHERE changes()=1").bind(id,name,description,uid,now),env.DB.prepare("INSERT INTO vc_memberships(group_id,user_id,role,joined_at) SELECT ?,?,'owner',? WHERE EXISTS(SELECT 1 FROM vc_groups WHERE id=?)").bind(id,uid,now,id),env.DB.prepare("INSERT INTO vc_wallet_ledger(user_id,delta,reason,reference_id,created_at) SELECT ?,-250,?,?,? WHERE EXISTS(SELECT 1 FROM vc_groups WHERE id=?)").bind(uid,"group_creation:"+id,"group:"+id,now,id)]);
   if(!r?.[1]?.meta?.changes)return out({error:"برای ساخت گروه به ۲۵۰ سکه نیاز داری."},402);const wallet=await env.DB.prepare("SELECT coins FROM vc_users WHERE id=?").bind(uid).first();return out({group:{id,name,description},coins:wallet.coins},201);
  }return allow("GET, POST");
 }
 const gm=path.match(/^\/groups\/([A-Z0-9]{8})$/);
 if(gm){if(request.method!=="GET")return allow("GET");const g=await env.DB.prepare("SELECT id,name,description,owner_id,visibility,created_at FROM vc_groups WHERE id=?").bind(gm[1]).first();if(!g)return out({error:"گروه پیدا نشد."},404);const member=await env.DB.prepare("SELECT role FROM vc_memberships WHERE group_id=? AND user_id=?").bind(g.id,uid).first();if(g.visibility==="private"&&!member)return out({error:"این گروه خصوصی است و فقط اعضا می‌توانند آن را ببینند."},403);return out({group:g,membership:member||null});}
 const join=path.match(/^\/groups\/([A-Z0-9]{8})\/join$/);
 if(join){if(request.method!=="POST")return allow("POST");if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);const g=await env.DB.prepare("SELECT id FROM vc_groups WHERE id=? AND visibility='public'").bind(join[1]).first();if(!g)return out({error:"گروه پیدا نشد."},404);await env.DB.prepare("INSERT OR IGNORE INTO vc_memberships(group_id,user_id,role,joined_at) VALUES(?,?,'member',?)").bind(g.id,uid,Date.now()).run();return out({ok:true});}
 const gc=path.match(/^\/groups\/([A-Z0-9]{8})\/messages$/);
 if(gc){const gid=gc[1],member=await env.DB.prepare("SELECT 1 ok FROM vc_memberships WHERE group_id=? AND user_id=?").bind(gid,uid).first();if(!member)return out({error:"فقط اعضای گروه به چت دسترسی دارند."},403);
  if(request.method==="GET"){const before=Number(url.searchParams.get("before"))||Number.MAX_SAFE_INTEGER,r=await env.DB.prepare("SELECT id,sender_id,body,created_at FROM vc_messages WHERE scope='group' AND scope_id=? AND id<? ORDER BY id DESC LIMIT 50").bind(gid,before).all();return out({messages:(r.results||[]).reverse()});}
  if(request.method==="POST"){if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);const b=await body(request),message=clean(b?.message,500);if(!message)return out({error:"پیام خالی است."},400);if(await rateLimited(env,"vc_messages",uid))return out({error:"کمی آهسته‌تر پیام بفرست."},429);await env.DB.prepare("INSERT INTO vc_messages(scope,scope_id,sender_id,body,created_at) VALUES('group',?,?,?,?)").bind(gid,uid,message,Date.now()).run();return out({ok:true});}return allow("GET, POST");
 }
 if(path==="/people"){if(request.method!=="GET")return allow("GET");const q=clean(url.searchParams.get("q"),40),r=q?await env.DB.prepare("SELECT id,username,display_name FROM vc_users WHERE id<>? AND banned=0 AND (username LIKE ? OR display_name LIKE ?) ORDER BY created_at DESC LIMIT 25").bind(uid,"%"+q+"%","%"+q+"%").all():await env.DB.prepare("SELECT id,username,display_name FROM vc_users WHERE id<>? AND banned=0 ORDER BY created_at DESC LIMIT 15").bind(uid).all();return out({people:r.results||[]});}
 if(path==="/dm/conversations"){if(request.method!=="GET")return allow("GET");const r=await env.DB.prepare(`SELECT u.id,u.username,u.display_name,(SELECT body FROM vc_direct_messages d WHERE (d.sender_id=u.id AND d.recipient_id=?) OR (d.sender_id=? AND d.recipient_id=u.id) ORDER BY d.id DESC LIMIT 1) last_message,(SELECT created_at FROM vc_direct_messages d WHERE (d.sender_id=u.id AND d.recipient_id=?) OR (d.sender_id=? AND d.recipient_id=u.id) ORDER BY d.id DESC LIMIT 1) last_at FROM vc_users u WHERE u.id IN (SELECT recipient_id FROM vc_direct_messages WHERE sender_id=? UNION SELECT sender_id FROM vc_direct_messages WHERE recipient_id=?) AND u.banned=0 ORDER BY last_at DESC LIMIT 40`).bind(uid,uid,uid,uid,uid,uid).all();return out({conversations:r.results||[]});}
 const dm=path.match(/^\/dm\/([a-f0-9-]{36})\/messages$/i);
 if(dm){const recipient=dm[1];if(recipient===uid)return out({error:"نمی‌توانی به خودت پیام بدهی."},400);if(!await env.DB.prepare("SELECT id FROM vc_users WHERE id=? AND banned=0").bind(recipient).first())return out({error:"این کاربر پیدا نشد یا در دسترس نیست."},404);
  if(request.method==="GET"){const before=Number(url.searchParams.get("before"))||Number.MAX_SAFE_INTEGER,r=await env.DB.prepare("SELECT id,sender_id,recipient_id,body,created_at FROM vc_direct_messages WHERE ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?)) AND id<? ORDER BY id DESC LIMIT 50").bind(uid,recipient,recipient,uid,before).all();return out({messages:(r.results||[]).reverse()});}
  if(request.method==="POST"){if(!originOK(request))return out({error:"مبدأ درخواست معتبر نیست."},403);const b=await body(request),message=clean(b?.message,1000);if(!message)return out({error:"پیام خالی است."},400);if(await rateLimited(env,"vc_direct_messages",uid))return out({error:"کمی آهسته‌تر پیام بفرست."},429);await env.DB.prepare("INSERT INTO vc_direct_messages(sender_id,recipient_id,body,created_at) VALUES(?,?,?,?)").bind(uid,recipient,message,Date.now()).run();return out({ok:true},201);}return allow("GET, POST");
 }
 return out({error:"مسیر پیدا نشد."},404);
}
