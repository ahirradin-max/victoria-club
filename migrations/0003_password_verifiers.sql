-- Layered password verifiers keep legacy 310,000-round client PBKDF2
-- hashes compatible while the Worker performs only 100,000 server-side rounds.
CREATE TABLE IF NOT EXISTS vc_password_verifiers (
  user_id TEXT PRIMARY KEY REFERENCES vc_users(id) ON DELETE CASCADE,
  server_salt TEXT NOT NULL,
  verifier_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
