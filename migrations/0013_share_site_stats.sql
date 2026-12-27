-- Single-row site-wide share counters, updated atomically with share writes so
-- POST /api/me/shares reads one row instead of scanning the shares table.
CREATE TABLE share_site_stats (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  day_start    INTEGER NOT NULL DEFAULT 0,
  site_today   INTEGER NOT NULL DEFAULT 0,
  stored_bytes INTEGER NOT NULL DEFAULT 0
);

INSERT INTO share_site_stats (id, day_start, site_today, stored_bytes)
SELECT
  1,
  (CAST(strftime('%s', 'now') AS INTEGER) / 86400) * 86400000,
  (SELECT COUNT(*) FROM shares WHERE created_at >= (CAST(strftime('%s', 'now') AS INTEGER) / 86400) * 86400000),
  (SELECT COALESCE(SUM(COALESCE(bytes, 5242880 * parts)), 0) FROM shares WHERE status IN ('pending', 'uploading', 'live', 'held'))
    + (SELECT COALESCE(SUM(bytes), 0) FROM shares WHERE preserved = 1 AND status = 'removed');
