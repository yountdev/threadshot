-- Express Mode in the Siri Shortcut signs in with a key instead of a cookie.
-- One per account; only its hash is kept.
CREATE TABLE shortcut_keys (
  key_hash     TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
