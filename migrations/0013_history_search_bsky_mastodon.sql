-- Index Bluesky handles and Mastodon hosts/handles in history search, and
-- backfill existing rows for those platforms.
DROP TRIGGER IF EXISTS exports_search_insert;

CREATE TRIGGER exports_search_insert AFTER INSERT ON exports BEGIN
  INSERT INTO exports_search (rowid, title, source, owner) VALUES (
    new.rowid,
    new.title,
    CASE new.platform
      WHEN 'x' THEN 'x twitter ' || substr(new.source_url, 15, MAX(0, instr(substr(new.source_url, 15), '/') - 1))
      WHEN 'reddit' THEN 'reddit ' || substr(new.source_url, 26, MAX(0, instr(substr(new.source_url, 26), '/') - 1))
      WHEN 'hn' THEN 'hn hacker news'
      WHEN 'bsky' THEN 'bsky bluesky ' || substr(new.source_url, 26, MAX(0, instr(substr(new.source_url, 26), '/') - 1))
      WHEN 'mastodon' THEN 'mastodon '
        || substr(new.source_url, 9, MAX(0, instr(substr(new.source_url, 9), '/') - 1))
        || CASE
             WHEN instr(new.source_url, '/@') > 0 THEN ' ' || substr(
               substr(new.source_url, instr(new.source_url, '/@') + 2),
               1,
               MAX(0, instr(substr(new.source_url, instr(new.source_url, '/@') + 2), '/') - 1)
             )
             ELSE ''
           END
      ELSE new.platform
    END,
    hex(new.user_id)
  );
END;

DELETE FROM exports_search
WHERE rowid IN (SELECT rowid FROM exports WHERE platform IN ('bsky', 'mastodon'));

INSERT INTO exports_search (rowid, title, source, owner)
SELECT
  rowid,
  title,
  CASE platform
    WHEN 'bsky' THEN 'bsky bluesky ' || substr(source_url, 26, MAX(0, instr(substr(source_url, 26), '/') - 1))
    WHEN 'mastodon' THEN 'mastodon '
      || substr(source_url, 9, MAX(0, instr(substr(source_url, 9), '/') - 1))
      || CASE
           WHEN instr(source_url, '/@') > 0 THEN ' ' || substr(
             substr(source_url, instr(source_url, '/@') + 2),
             1,
             MAX(0, instr(substr(source_url, instr(source_url, '/@') + 2), '/') - 1)
           )
           ELSE ''
         END
  END,
  hex(user_id)
FROM exports
WHERE platform IN ('bsky', 'mastodon');
