-- Daily caps for animated exports and Express Mode (src/server/exportQuota.ts),
-- updated atomically in D1 so concurrent requests can't bypass a cap.
-- bucket_type is 'site', 'account', or 'visitor'; visitor bucket_id is a
-- truncated SHA-256 hex digest, never a raw IP address.
CREATE TABLE daily_quotas (
  prefix      TEXT NOT NULL,
  day         TEXT NOT NULL,
  bucket_type TEXT NOT NULL,
  bucket_id   TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, day, bucket_type, bucket_id)
);
CREATE INDEX daily_quotas_day ON daily_quotas(day);
