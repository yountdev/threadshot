-- Extend history search indexing to Bluesky and Mastodon exports, keep the
-- index in sync when indexed columns change, and backfill existing rows.
DROP TRIGGER IF EXISTS exports_search_insert;

CREATE TRIGGER exports_search_insert AFTER INSERT ON exports BEGIN
  INSERT INTO exports_search (rowid, title, source, owner) VALUES (
    new.rowid,
    new.title,
    CASE new.platform
      WHEN 'x' THEN 'x twitter ' || substr(new.source_url, 15, instr(substr(new.source_url, 15), '/') - 1)
      WHEN 'reddit' THEN 'reddit ' || substr(new.source_url, 26, instr(substr(new.source_url, 26), '/') - 1)
      WHEN 'hn' THEN 'hn hacker news'
      WHEN 'bsky' THEN 'bsky bluesky ' || substr(new.source_url, 26, max(0, instr(substr(new.source_url, 26), '/') - 1))
      WHEN 'mastodon' THEN 'mastodon '
        || substr(new.source_url, 9, max(0, instr(substr(new.source_url, 9), '/') - 1))
        || ' '
        || CASE WHEN instr(new.source_url, '/@') > 0
             THEN substr(
               substr(new.source_url, instr(new.source_url, '/@') + 2),
               1,
               max(0, instr(substr(new.source_url, instr(new.source_url, '/@') + 2), '/') - 1)
             )
             ELSE ''
           END
      ELSE new.platform
    END,
    hex(new.user_id)
  );
END;

DROP TRIGGER IF EXISTS exports_search_update;

CREATE TRIGGER exports_search_update
AFTER UPDATE OF title, platform, source_url, user_id ON exports
WHEN old.title IS NOT new.title
  OR old.platform IS NOT new.platform
  OR old.source_url IS NOT new.source_url
  OR old.user_id IS NOT new.user_id
BEGIN
  DELETE FROM exports_search WHERE rowid = old.rowid;
  INSERT INTO exports_search (rowid, title, source, owner) VALUES (
    new.rowid,
    new.title,
    CASE new.platform
      WHEN 'x' THEN 'x twitter ' || substr(new.source_url, 15, instr(substr(new.source_url, 15), '/') - 1)
      WHEN 'reddit' THEN 'reddit ' || substr(new.source_url, 26, instr(substr(new.source_url, 26), '/') - 1)
      WHEN 'hn' THEN 'hn hacker news'
      WHEN 'bsky' THEN 'bsky bluesky ' || substr(new.source_url, 26, max(0, instr(substr(new.source_url, 26), '/') - 1))
      WHEN 'mastodon' THEN 'mastodon '
        || substr(new.source_url, 9, max(0, instr(substr(new.source_url, 9), '/') - 1))
        || ' '
        || CASE WHEN instr(new.source_url, '/@') > 0
             THEN substr(
               substr(new.source_url, instr(new.source_url, '/@') + 2),
               1,
               max(0, instr(substr(new.source_url, instr(new.source_url, '/@') + 2), '/') - 1)
             )
             ELSE ''
           END
      ELSE new.platform
    END,
    hex(new.user_id)
  );
END;

DELETE FROM exports_search;

INSERT INTO exports_search (rowid, title, source, owner)
SELECT
  rowid,
  title,
  CASE platform
    WHEN 'x' THEN 'x twitter ' || substr(source_url, 15, instr(substr(source_url, 15), '/') - 1)
    WHEN 'reddit' THEN 'reddit ' || substr(source_url, 26, instr(substr(source_url, 26), '/') - 1)
    WHEN 'hn' THEN 'hn hacker news'
    WHEN 'bsky' THEN 'bsky bluesky ' || substr(source_url, 26, max(0, instr(substr(source_url, 26), '/') - 1))
    WHEN 'mastodon' THEN 'mastodon '
      || substr(source_url, 9, max(0, instr(substr(source_url, 9), '/') - 1))
      || ' '
      || CASE WHEN instr(source_url, '/@') > 0
           THEN substr(
             substr(source_url, instr(source_url, '/@') + 2),
             1,
             max(0, instr(substr(source_url, instr(source_url, '/@') + 2), '/') - 1)
           )
           ELSE ''
         END
    ELSE platform
  END,
  hex(user_id)
FROM exports;
