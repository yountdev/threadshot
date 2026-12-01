-- Full-text search over history. Indexes only text the exports table already
-- holds: the title, plus the platform and the X handle or subreddit taken from
-- the post link. Rows share the export's rowid; triggers keep it in step with
-- every insert and delete, including trims, clear all and account deletes.
CREATE VIRTUAL TABLE exports_search USING fts5(
  title,
  source,
  owner,                                   -- hex(user_id), one token per account
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER exports_search_insert AFTER INSERT ON exports BEGIN
  INSERT INTO exports_search (rowid, title, source, owner) VALUES (
    new.rowid,
    new.title,
    CASE new.platform
      WHEN 'x' THEN 'x twitter ' || substr(new.source_url, 15, instr(substr(new.source_url, 15), '/') - 1)
      WHEN 'reddit' THEN 'reddit ' || substr(new.source_url, 26, instr(substr(new.source_url, 26), '/') - 1)
      WHEN 'hn' THEN 'hn hacker news'
      ELSE new.platform
    END,
    hex(new.user_id)
  );
END;

CREATE TRIGGER exports_search_delete AFTER DELETE ON exports BEGIN
  DELETE FROM exports_search WHERE rowid = old.rowid;
END;

INSERT INTO exports_search (rowid, title, source, owner)
SELECT
  rowid,
  title,
  CASE platform
    WHEN 'x' THEN 'x twitter ' || substr(source_url, 15, instr(substr(source_url, 15), '/') - 1)
    WHEN 'reddit' THEN 'reddit ' || substr(source_url, 26, instr(substr(source_url, 26), '/') - 1)
    WHEN 'hn' THEN 'hn hacker news'
    ELSE platform
  END,
  hex(user_id)
FROM exports;
