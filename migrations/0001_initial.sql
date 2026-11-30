PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  firebase_uid TEXT NOT NULL,
  firebase_email TEXT NOT NULL,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expiry ON oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS drive_connections (
  firebase_uid TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  google_email TEXT NOT NULL,
  refresh_token_enc TEXT NOT NULL,
  refresh_token_iv TEXT NOT NULL,
  drive_file_id TEXT,
  last_backup_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drive_connections_google_sub ON drive_connections(google_sub);
