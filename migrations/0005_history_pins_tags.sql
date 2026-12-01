-- Pinned history entries stay at the top and are never trimmed.
ALTER TABLE exports ADD COLUMN pinned_at INTEGER;
CREATE INDEX exports_user_pinned ON exports(user_id, pinned_at) WHERE pinned_at IS NOT NULL;

-- Tags group history entries. A tag with no entries left is removed.
CREATE TABLE tags (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL COLLATE NOCASE,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, name)
);

CREATE TABLE export_tags (
  export_id TEXT NOT NULL REFERENCES exports(id) ON DELETE CASCADE,
  tag_id    TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (export_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX export_tags_tag ON export_tags(tag_id, export_id);

-- Pin and tag changes per account per UTC day, to keep D1 inside Workers Free.
ALTER TABLE users ADD COLUMN history_edits_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN history_edits INTEGER NOT NULL DEFAULT 0;
