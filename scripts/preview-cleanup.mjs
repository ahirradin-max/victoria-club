const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || "cfd4d8d479a392b8055d0ce106d6eb1a";
const databaseId = process.env.PREVIEW_D1_DATABASE_ID || "7daa2146-eea0-4475-bdf9-02ce3f98c639";
const token = process.env.CLOUDFLARE_API_TOKEN;
const runId = String(process.env.GITHUB_RUN_ID || "").replace(/[^0-9]/g, "").slice(-12);
if (!runId) throw new Error("GITHUB_RUN_ID is required for scoped Preview cleanup.");
if (!token) throw new Error("CLOUDFLARE_API_TOKEN is required for Preview cleanup.");

const usernames = ["vcsmoke" + runId, "vcpeer" + runId];
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
async function execute(sql, params = []) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ sql, params }),
    signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.success !== true) {
    throw new Error("Cloudflare D1 cleanup query failed: " + JSON.stringify(payload.errors || payload));
  }
  return payload;
}

const placeholders = usernames.map(() => "?").join(",");
const users = `SELECT id FROM vc_users WHERE username IN (${placeholders})`;
const params = usernames;
const statements = [
  `DELETE FROM vc_direct_messages WHERE sender_id IN (${users}) OR recipient_id IN (${users})`,
  `DELETE FROM vc_messages WHERE sender_id IN (${users})`,
  `DELETE FROM vc_memberships WHERE user_id IN (${users}) OR group_id IN (SELECT id FROM vc_groups WHERE owner_id IN (${users}))`,
  `DELETE FROM vc_groups WHERE owner_id IN (${users})`,
  `DELETE FROM vc_wallet_ledger WHERE user_id IN (${users})`,
  `DELETE FROM vc_sessions WHERE user_id IN (${users})`,
  `DELETE FROM vc_password_verifiers WHERE user_id IN (${users})`,
  `DELETE FROM vc_admin_audit WHERE actor_id IN (${users}) OR target_id IN (${users})`,
  `DELETE FROM vc_announcements WHERE author_id IN (${users})`,
  `DELETE FROM vc_users WHERE username IN (${placeholders})`
];
for (const sql of statements) {
  const repetitions = (sql.match(/\?/g) || []).length;
  const queryParams = repetitions === params.length ? params : Array.from({ length: repetitions }, () => params).flat();
  await execute(sql, queryParams);
}
const remaining = await execute(`SELECT COUNT(*) AS count FROM vc_users WHERE username IN (${placeholders})`, params);
const count = remaining.result?.[0]?.results?.[0]?.count;
if (count !== 0) throw new Error("Preview smoke accounts remain after cleanup.");
console.log(JSON.stringify({ ok: true, removedUsernames: usernames }));
