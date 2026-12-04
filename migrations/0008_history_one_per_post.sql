-- One history entry per post. post_key names the post: X posts by their
-- status id (the handle in the link can differ), others by their link.
-- kinds lists every format made from the post, comma separated; kind is the
-- latest one.
ALTER TABLE exports ADD COLUMN post_key TEXT;
ALTER TABLE exports ADD COLUMN kinds TEXT;
-- Exports recorded per account per UTC day, merged ones included, for the
-- daily cap (a row count no longer sees repeat exports).
ALTER TABLE users ADD COLUMN history_saves_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN history_saves INTEGER NOT NULL DEFAULT 0;

UPDATE exports SET
  kinds = kind,
  post_key = CASE platform
    WHEN 'x' THEN 'x:' || substr(source_url, instr(source_url, '/status/') + 8)
    ELSE source_url
  END;

CREATE INDEX exports_post_merge ON exports(user_id, post_key);

-- Each post keeps the entry with a thumbnail if there is one, else the newest.
-- Tags and public links move to it first; it then takes the newest time,
-- format and settings, the earliest pin, and every format made.
INSERT OR IGNORE INTO export_tags (export_id, tag_id)
SELECT
  (SELECT k.id FROM exports k WHERE k.user_id = e.user_id AND k.post_key = e.post_key
   ORDER BY k.has_thumbnail DESC, k.created_at DESC, k.id DESC LIMIT 1),
  t.tag_id
FROM export_tags t JOIN exports e ON e.id = t.export_id;

UPDATE shares SET export_id = (
  SELECT (SELECT k.id FROM exports k WHERE k.user_id = e.user_id AND k.post_key = e.post_key
          ORDER BY k.has_thumbnail DESC, k.created_at DESC, k.id DESC LIMIT 1)
  FROM exports e WHERE e.id = shares.export_id
)
WHERE export_id IN (SELECT id FROM exports);

UPDATE exports SET
  created_at = (SELECT MAX(g.created_at) FROM exports g WHERE g.user_id = exports.user_id AND g.post_key = exports.post_key),
  kind = (SELECT g.kind FROM exports g WHERE g.user_id = exports.user_id AND g.post_key = exports.post_key
          ORDER BY g.created_at DESC, g.id DESC LIMIT 1),
  settings = (SELECT g.settings FROM exports g WHERE g.user_id = exports.user_id AND g.post_key = exports.post_key
              ORDER BY g.created_at DESC, g.id DESC LIMIT 1),
  pinned_at = (SELECT MIN(g.pinned_at) FROM exports g WHERE g.user_id = exports.user_id AND g.post_key = exports.post_key),
  kinds = (SELECT group_concat(k, ',') FROM (
             SELECT DISTINCT g.kind AS k FROM exports g
             WHERE g.user_id = exports.user_id AND g.post_key = exports.post_key ORDER BY g.kind DESC))
WHERE (SELECT COUNT(*) FROM exports g WHERE g.user_id = exports.user_id AND g.post_key = exports.post_key) > 1
  AND id = (SELECT k.id FROM exports k WHERE k.user_id = exports.user_id AND k.post_key = exports.post_key
            ORDER BY k.has_thumbnail DESC, k.created_at DESC, k.id DESC LIMIT 1);

-- The rest go; their tags and search rows follow through the cascade and the
-- delete trigger, and the nightly sweep removes their thumbnails from R2.
DELETE FROM export_tags WHERE export_id IN (
  SELECT e.id FROM exports e
  WHERE e.id != (SELECT k.id FROM exports k WHERE k.user_id = e.user_id AND k.post_key = e.post_key
                 ORDER BY k.has_thumbnail DESC, k.created_at DESC, k.id DESC LIMIT 1)
);
DELETE FROM exports WHERE id IN (
  SELECT e.id FROM exports e
  WHERE e.id != (SELECT k.id FROM exports k WHERE k.user_id = e.user_id AND k.post_key = e.post_key
                 ORDER BY k.has_thumbnail DESC, k.created_at DESC, k.id DESC LIMIT 1)
);

DROP INDEX exports_post_merge;
CREATE UNIQUE INDEX exports_user_post ON exports(user_id, post_key);
