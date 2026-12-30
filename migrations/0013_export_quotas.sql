-- Daily counters for animated (GIF/MP4) exports and Express Mode renders.
-- Keyed by feature prefix, UTC day, scope (site/account/visitor) and subject
-- (empty for site, user_id for account, truncated SHA-256 hash for visitor).
-- Rows older than two UTC days are pruned by the nightly worker cron.
CREATE TABLE export_quotas (
  prefix  TEXT NOT NULL,
  day     TEXT NOT NULL,
  scope   TEXT NOT NULL,
  subject TEXT NOT NULL,
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, day, scope, subject)
);
CREATE INDEX export_quotas_day ON export_quotas(day);
