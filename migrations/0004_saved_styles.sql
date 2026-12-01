-- Saved named styles: a few sets of editor options per account.
CREATE TABLE styles (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL COLLATE NOCASE,
  settings   TEXT NOT NULL,              -- JSON of the editor options
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, name)
);
CREATE INDEX styles_user_time ON styles(user_id, created_at, id);

-- Style writes per account per UTC day, to keep D1 inside Workers Free.
ALTER TABLE users ADD COLUMN style_writes_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN style_writes INTEGER NOT NULL DEFAULT 0;
