-- Public share pages (/s/<id>): one row per link. The image is in the SHARES
-- R2 bucket under shares/<id>. No foreign key to users: a removal record
-- outlives the account that made it.
CREATE TABLE shares (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  export_id    TEXT,                       -- history entry, when there is one
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | uploading | live | held | expired | deleted | removed
  platform     TEXT NOT NULL,
  source_url   TEXT NOT NULL,
  title        TEXT NOT NULL,
  alt_text     TEXT NOT NULL,
  content_type TEXT,
  width        INTEGER,
  height       INTEGER,
  bytes        INTEGER,
  md5          TEXT,                       -- R2's checksum, for the blocklist
  reports      INTEGER NOT NULL DEFAULT 0, -- open reports
  removed_at   INTEGER,
  removed_reason TEXT,
  preserved    INTEGER NOT NULL DEFAULT 0, -- image kept under preserved/<id>
  restored_at  INTEGER                     -- last time a review put it back up
);
CREATE INDEX shares_user_time ON shares(user_id, created_at);
CREATE INDEX shares_expiry ON shares(expires_at);
CREATE INDEX shares_export ON shares(export_id);
CREATE INDEX shares_review ON shares(reports) WHERE reports > 0;
CREATE INDEX shares_created ON shares(created_at);
CREATE INDEX shares_status ON shares(status, expires_at);
CREATE INDEX shares_preserved ON shares(removed_at) WHERE preserved = 1;
CREATE INDEX shares_md5 ON shares(md5) WHERE md5 IS NOT NULL;

-- Reports from anyone with the link. `reporter` is a keyed hash of the
-- network address and the link, so one person counts once per link.
CREATE TABLE share_reports (
  id          TEXT PRIMARY KEY,
  share_id    TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  reason      TEXT NOT NULL,
  details     TEXT,
  reporter    TEXT NOT NULL,
  resolved_at INTEGER,
  UNIQUE (share_id, reporter)
);
CREATE INDEX share_reports_share ON share_reports(share_id, created_at);

-- Accounts that may no longer make links, and images (by MD5) that can't be
-- shared again after a removal.
CREATE TABLE share_blocks (
  kind       TEXT NOT NULL,                -- 'user' | 'md5'
  value      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reason     TEXT,
  PRIMARY KEY (kind, value)
);
