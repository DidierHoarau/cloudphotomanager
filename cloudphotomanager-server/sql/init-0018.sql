-- Free-text search index (M5): FTS5 over the searchable columns so search no
-- longer needs a leading-wildcard full-table scan. External-content table keyed
-- by files.rowid; the trigram tokenizer preserves the previous
-- LIKE '%token%' substring semantics (case-insensitive) for 3+ char tokens.
CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
  keywords,
  placeCity,
  placeRegion,
  placeCountry,
  placeCountryCode,
  content='files',
  content_rowid='rowid',
  tokenize='trigram'
);

-- Keep the index in sync on every write path (single rows, batches, upserts
-- and bulk deletes) without touching the application code.
CREATE TRIGGER IF NOT EXISTS files_fts_ai AFTER INSERT ON files BEGIN
  INSERT INTO files_fts(rowid, keywords, placeCity, placeRegion, placeCountry, placeCountryCode)
  VALUES (new.rowid, new.keywords, new.placeCity, new.placeRegion, new.placeCountry, new.placeCountryCode);
END;

CREATE TRIGGER IF NOT EXISTS files_fts_ad AFTER DELETE ON files BEGIN
  INSERT INTO files_fts(files_fts, rowid, keywords, placeCity, placeRegion, placeCountry, placeCountryCode)
  VALUES ('delete', old.rowid, old.keywords, old.placeCity, old.placeRegion, old.placeCountry, old.placeCountryCode);
END;

CREATE TRIGGER IF NOT EXISTS files_fts_au AFTER UPDATE OF keywords, placeCity, placeRegion, placeCountry, placeCountryCode ON files BEGIN
  INSERT INTO files_fts(files_fts, rowid, keywords, placeCity, placeRegion, placeCountry, placeCountryCode)
  VALUES ('delete', old.rowid, old.keywords, old.placeCity, old.placeRegion, old.placeCountry, old.placeCountryCode);
  INSERT INTO files_fts(rowid, keywords, placeCity, placeRegion, placeCountry, placeCountryCode)
  VALUES (new.rowid, new.keywords, new.placeCity, new.placeRegion, new.placeCountry, new.placeCountryCode);
END;

-- Backfill the index for rows that predate this migration.
INSERT INTO files_fts(files_fts) VALUES('rebuild');
