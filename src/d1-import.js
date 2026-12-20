/**
 * Controlled, page-sized importer for the legacy SocialHub export.
 *
 * This module is deliberately not mounted as an HTTP route. Call it only from
 * an operator-controlled migration runner after the source export is verified.
 * It never deletes or updates target rows and is safe to retry with identical data.
 */
const MAX_PAGE = 25;

const TABLES = {
  users: {
    target: "vc_users",
    columns: ["id","username","display_name","password_salt","password_hash","coins","role","banned","status","created_at","updated_at"],
    key: ["id"],
    map: r => ({ id:r.id, username:r.username, display_name:r.display_name, password_salt:r.password_salt, password_hash:r.password_hash, coins:r.coins, role:r.role, banned:r.banned, status:Number(r.banned) ? "suspended" : "active", created_at:r.created_at, updated_at:r.created_at }),
    valid: r => str(r.id) && str(r.username) && str(r.display_name) && encodedBytes(r.password_salt, 16) && encodedBytes(r.password_hash, 32) && int(r.coins) && r.coins >= 0 && ["member","moderator","admin","super_admin","owner"].includes(r.role) && bit(r.banned) && int(r.created_at)
  },
  groups: {
    target:"vc_groups", columns:["id","name","description","owner_id","visibility","created_at"], key:["id"],
    map:r=>({id:r.id,name:r.name,description:r.description ?? "",owner_id:r.owner_id,visibility:r.visibility,created_at:r.created_at}),
    valid:r=>str(r.id)&&str(r.name)&&str(r.owner_id)&&["public","private"].includes(r.visibility)&&int(r.created_at)&&(r.description==null||typeof r.description==="string")
  },
  memberships: {
    target:"vc_memberships", columns:["group_id","user_id","role","joined_at"], key:["group_id","user_id"],
    map:r=>({group_id:r.group_id,user_id:r.user_id,role:r.role,joined_at:r.joined_at}),
    valid:r=>str(r.group_id)&&str(r.user_id)&&["member","moderator","owner"].includes(r.role)&&int(r.joined_at)
  },
  messages: {
    target:"vc_messages", columns:["id","scope","scope_id","sender_id","body","created_at"], key:["id"],
    map:r=>({id:r.id,scope:r.scope,scope_id:r.scope_id,sender_id:r.sender_id,body:r.body,created_at:r.created_at}),
    valid:r=>int(r.id)&&["group","room"].includes(r.scope)&&str(r.scope_id)&&str(r.sender_id)&&str(r.body)&&r.body.length<=1000&&int(r.created_at)
  },
  wallet_ledger: {
    target:"vc_wallet_ledger", columns:["id","user_id","delta","reason","reference_id","created_at"], key:["id"],
    map:r=>({id:r.id,user_id:r.user_id,delta:r.delta,reason:r.reason,reference_id:r.reference_id??null,created_at:r.created_at}),
    valid:r=>int(r.id)&&str(r.user_id)&&int(r.delta)&&str(r.reason)&&(r.reference_id==null||str(r.reference_id))&&int(r.created_at)
  },
  admin_audit: {
    target:"vc_admin_audit", columns:["id","actor_id","action","target_id","details","created_at"], key:["id"],
    map:r=>({id:r.id,actor_id:r.actor_id,action:r.action,target_id:r.target_id??null,details:r.details??"",created_at:r.created_at}),
    valid:r=>int(r.id)&&str(r.actor_id)&&str(r.action)&&(r.target_id==null||str(r.target_id))&&(r.details==null||typeof r.details==="string")&&int(r.created_at)
  },
  announcements: {
    target:"vc_announcements", columns:["id","author_id","title","body","created_at"], key:["id"],
    map:r=>({id:r.id,author_id:r.author_id,title:r.title,body:r.body,created_at:r.created_at}),
    valid:r=>int(r.id)&&str(r.author_id)&&str(r.title)&&r.title.length<=80&&str(r.body)&&r.body.length<=500&&int(r.created_at)
  },
  direct_messages: {
    target:"vc_direct_messages", columns:["id","sender_id","recipient_id","body","created_at"], key:["id"],
    map:r=>({id:r.id,sender_id:r.sender_id,recipient_id:r.recipient_id,body:r.body,created_at:r.created_at}),
    valid:r=>int(r.id)&&str(r.sender_id)&&str(r.recipient_id)&&str(r.body)&&int(r.created_at)
  }
};

const str = v => typeof v === "string" && v.length > 0;
const int = v => Number.isSafeInteger(v);
const bit = v => v === 0 || v === 1;
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const fromB64url = value => Uint8Array.from(
  atob(value.replace(/-/g, "+").replace(/_/g, "/")),
  c => c.charCodeAt(0)
);
const encodedBytes = (value, length) => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try { return fromB64url(value).length === length; } catch { return false; }
};

export async function legacyPasswordVerifier(user) {
  // Preserve the original 310k PBKDF2 hash as the client-derived key, then
  // wrap it in a Workers-compatible 100k PBKDF2 verifier with a stable salt.
  const seed = new TextEncoder().encode("victoria-club-password-verifier-v1:" + user.id + ":" + user.password_hash);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", seed));
  const serverSalt = b64url(digest.slice(0, 16));
  const material = await crypto.subtle.importKey("raw", fromB64url(user.password_hash), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: fromB64url(serverSalt), iterations: 100000, hash: "SHA-256"
  }, material, 256);
  return { serverSalt, verifierHash: b64url(bits) };
}

function sameValue(a,b) {
  return a === b || (a == null && b == null);
}

export function buildLegacyImportPage(table, rows) {
  const spec = TABLES[table];
  if (!spec) throw new TypeError("Unsupported legacy table");
  if (!Array.isArray(rows) || rows.length > MAX_PAGE) throw new RangeError("Import page must contain 0–25 rows");
  const mapped = rows.map((row,index) => {
    if (!row || typeof row !== "object" || !spec.valid(row)) throw new TypeError("Invalid row at index " + index + " for " + table);
    return spec.map(row);
  });
  const seen = new Set();
  for (const row of mapped) {
    const key = spec.key.map(k=>String(row[k])).join("\u0000");
    if (seen.has(key)) throw new TypeError("Duplicate primary key inside import page");
    seen.add(key);
  }
  return { target:spec.target, columns:spec.columns, keys:spec.key, rows:mapped };
}

/**
 * Import one already-verified export page. Existing rows are compared field by
 * field: identical retries are accepted, conflicting IDs abort the operation.
 * Foreign-key order is the caller's responsibility and is documented in the
 * migration plan. No source sessions or plaintext credentials are accepted.
 */
export async function importLegacyPage(env, table, rows) {
  if (!env?.DB || typeof env.DB.batch !== "function" || typeof env.DB.prepare !== "function") {
    throw new TypeError("D1 binding is required");
  }
  const page = buildLegacyImportPage(table, rows);
  if (!page.rows.length) return { table, received:0, inserted:0, alreadyPresent:0 };
  const passwordVerifiers = [];
  if (table === "users") {
    for (const row of page.rows) {
      const verifier = await legacyPasswordVerifier(row);
      passwordVerifiers.push({ userId: row.id, ...verifier });
      // Never persist the client-derived legacy key: store only the wrapped verifier.
      row.password_hash = verifier.verifierHash;
    }
  }
  const statements = page.rows.map(row => {
    const placeholders = page.columns.map(()=>"?").join(",");
    const values = page.columns.map(c=>row[c]);
    return env.DB.prepare(
      "INSERT INTO " + page.target + " (" + page.columns.join(",") + ") VALUES (" + placeholders + ") ON CONFLICT(" + page.keys.join(",") + ") DO NOTHING"
    ).bind(...values);
  });
  const results = await env.DB.batch(statements);
  let inserted = 0;
  for (let i=0;i<page.rows.length;i++) inserted += Number(results?.[i]?.meta?.changes || 0);
  let alreadyPresent = 0;
  for (const row of page.rows) {
    const where = page.keys.map(k=>k+"=?").join(" AND ");
    const existing = await env.DB.prepare(
      "SELECT " + page.columns.join(",") + " FROM " + page.target + " WHERE " + where
    ).bind(...page.keys.map(k=>row[k])).first();
    if (!existing) throw new Error("Import verification failed: row missing after batch");
    for (const column of page.columns) {
      if (!sameValue(existing[column],row[column])) {
        throw new Error("Import conflict detected in " + table + " for key " + page.keys.map(k=>row[k]).join("/"));
      }
    }
    if (!Number(results?.[page.rows.findIndex(candidate => candidate === row)]?.meta?.changes || 0)) alreadyPresent++;
  }

  let verifiersInserted = 0;
  if (table === "users") {
    const verifierResults = await env.DB.batch(passwordVerifiers.map(v => env.DB.prepare(
      "INSERT INTO vc_password_verifiers(user_id,server_salt,verifier_hash,created_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO NOTHING"
    ).bind(v.userId, v.serverSalt, v.verifierHash, Date.now())));
    verifiersInserted = verifierResults.reduce((sum,result)=>sum+Number(result?.meta?.changes||0),0);
    for (const verifier of passwordVerifiers) {
      const existing = await env.DB.prepare(
        "SELECT server_salt,verifier_hash FROM vc_password_verifiers WHERE user_id=?"
      ).bind(verifier.userId).first();
      if (!existing || existing.server_salt !== verifier.serverSalt || existing.verifier_hash !== verifier.verifierHash) {
        throw new Error("Password verifier import conflict for user " + verifier.userId);
      }
    }
  }
  return { table, received:page.rows.length, inserted, alreadyPresent, ...(table === "users" ? { verifiersInserted } : {}) };
}

/**
 * Legacy wallets started with an implicit 500-coin default. The old service
 * recorded later deltas, but did not write an opening-balance ledger row.
 */
export function legacyWalletExpectedBalance(ledgerRows) {
  if (!Array.isArray(ledgerRows)) throw new TypeError("Legacy wallet ledger rows must be an array");
  let balance = 500;
  for (const row of ledgerRows) {
    if (!row || !Number.isSafeInteger(row.delta)) throw new TypeError("Invalid legacy wallet delta");
    balance += row.delta;
    if (!Number.isSafeInteger(balance)) throw new RangeError("Legacy wallet balance exceeds safe integer range");
  }
  if (balance < 0) throw new RangeError("Legacy wallet balance cannot be negative");
  return balance;
}

export const LEGACY_IMPORT_ORDER = Object.freeze([
  "users","groups","memberships","messages","wallet_ledger","admin_audit","announcements","direct_messages"
]);
