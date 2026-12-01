-- Export history: metadata only, never the image or video.
CREATE TABLE exports (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  platform   TEXT NOT NULL,                -- 'x' | 'reddit'
  source_url TEXT NOT NULL,                -- canonical link to the post
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL,                -- 'png' | 'gif' | 'mp4'
  settings   TEXT                          -- JSON of the editor options used
);
CREATE INDEX exports_user_time ON exports(user_id, created_at, id);
