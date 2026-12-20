-- Victoria Club D1 compatibility layer.
-- Keep the existing generic users/posts/comments/groups tables intact.
-- The Durable Object SocialHub model is represented by vc_* tables to avoid
-- destructive schema changes or role-constraint conflicts.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS vc_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  coins INTEGER NOT NULL DEFAULT 500 CHECK(coins >= 0),
  role TEXT NOT NULL DEFAULT 'member'
    CHECK(role IN ('member','moderator','admin','super_admin','owner')),
  banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN (0,1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vc_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_sessions_user_idx ON vc_sessions(user_id);
CREATE INDEX IF NOT EXISTS vc_sessions_expiry_idx ON vc_sessions(expires_at);

CREATE TABLE IF NOT EXISTS vc_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','private')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_groups_owner_idx ON vc_groups(owner_id);
CREATE INDEX IF NOT EXISTS vc_groups_visibility_idx ON vc_groups(visibility,created_at);

CREATE TABLE IF NOT EXISTS vc_memberships (
  group_id TEXT NOT NULL REFERENCES vc_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','moderator','owner')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY(group_id,user_id)
);

CREATE TABLE IF NOT EXISTS vc_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL CHECK(scope IN ('group','room')),
  scope_id TEXT NOT NULL,
  sender_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK(length(body) <= 1000),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_messages_scope_idx ON vc_messages(scope,scope_id,id);
CREATE INDEX IF NOT EXISTS vc_messages_sender_time_idx ON vc_messages(sender_id,created_at);

CREATE TABLE IF NOT EXISTS vc_wallet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  reference_id TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_wallet_user_idx ON vc_wallet_ledger(user_id,id);

CREATE TABLE IF NOT EXISTS vc_admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  target_id TEXT REFERENCES vc_users(id) ON DELETE SET NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_admin_audit_actor_idx ON vc_admin_audit(actor_id,id);

CREATE TABLE IF NOT EXISTS vc_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK(length(title) <= 80),
  body TEXT NOT NULL CHECK(length(body) <= 500),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vc_direct_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL REFERENCES vc_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK(length(body) <= 1000),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS vc_direct_messages_pair_idx ON vc_direct_messages(sender_id,recipient_id,id);
CREATE INDEX IF NOT EXISTS vc_direct_messages_recipient_idx ON vc_direct_messages(recipient_id,sender_id,id);
CREATE INDEX IF NOT EXISTS vc_direct_messages_sender_time_idx ON vc_direct_messages(sender_id,created_at);
