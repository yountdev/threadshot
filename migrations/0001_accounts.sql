-- Passkey-only accounts: no email, no password.
CREATE TABLE users (
  id              TEXT PRIMARY KEY,
  created_at      INTEGER NOT NULL,
  history_enabled INTEGER NOT NULL DEFAULT 1
);

-- One row per passkey. An account can hold any number (phones, laptops, security keys).
CREATE TABLE passkeys (
  id           TEXT PRIMARY KEY,           -- credential id, base64url
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   TEXT NOT NULL,              -- base64url
  counter      INTEGER NOT NULL DEFAULT 0,
  transports   TEXT,                       -- JSON array
  backed_up    INTEGER NOT NULL DEFAULT 0,
  name         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user ON passkeys(user_id);

-- The id is the SHA-256 of the cookie's token, so a database leak holds no usable tokens.
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE recovery_codes (
  code_hash TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  used_at   INTEGER
);
CREATE INDEX recovery_codes_user ON recovery_codes(user_id);

-- WebAuthn challenges, kept for a few minutes between the options and verify calls.
CREATE TABLE auth_challenges (
  id         TEXT PRIMARY KEY,
  challenge  TEXT NOT NULL,
  kind       TEXT NOT NULL,                -- 'register' | 'add' | 'login'
  user_id    TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE user_settings (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings   TEXT NOT NULL,
  version    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
