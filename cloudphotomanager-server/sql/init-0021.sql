-- Geo filters on generated columns.
--
-- VIRTUAL generated columns are computed on read, so existing rows are
-- automatically covered (including rows seeded before this migration) and the
-- ALTER TABLE is metadata-only; CREATE INDEX materializes the values and
-- backfills the index once at migration time. json_valid(info) = 1 guards
-- against malformed/empty/NULL JSON in legacy rows so the migration cannot
-- fail on them (those rows yield NULL and are excluded from geo filters).
-- The CASE expression keeps the presence guard used by the previous
-- json_extract predicates: a file has coordinates only when both latitude and
-- longitude are present (decimal or legacy DMS array), with decimal preferred
-- over DMS and S/W references made negative.
ALTER TABLE "files" ADD COLUMN "geoLat" REAL GENERATED ALWAYS AS (
  CASE WHEN json_valid(info) = 1
    AND (
      json_extract(info, '$.exif.GPSInfo.GPSLatitudeDecimal') IS NOT NULL
      OR json_extract(info, '$.exif.GPSInfo.GPSLatitude[0]') IS NOT NULL
    )
    AND (
      json_extract(info, '$.exif.GPSInfo.GPSLongitudeDecimal') IS NOT NULL
      OR json_extract(info, '$.exif.GPSInfo.GPSLongitude[0]') IS NOT NULL
    )
  THEN COALESCE(
    json_extract(info, '$.exif.GPSInfo.GPSLatitudeDecimal'),
    (
      COALESCE(json_extract(info, '$.exif.GPSInfo.GPSLatitude[0]'), 0) +
      COALESCE(json_extract(info, '$.exif.GPSInfo.GPSLatitude[1]'), 0) / 60.0 +
      COALESCE(json_extract(info, '$.exif.GPSInfo.GPSLatitude[2]'), 0) / 3600.0
    ) * (CASE WHEN json_extract(info, '$.exif.GPSInfo.GPSLatitudeRef') = 'S' THEN -1 ELSE 1 END)
  )
  ELSE NULL END
) VIRTUAL;

ALTER TABLE "files" ADD COLUMN "geoLon" REAL GENERATED ALWAYS AS (
  CASE WHEN json_valid(info) = 1
    AND (
      json_extract(info, '$.exif.GPSInfo.GPSLatitudeDecimal') IS NOT NULL
      OR json_extract(info, '$.exif.GPSInfo.GPSLatitude[0]') IS NOT NULL
    )
    AND (
      json_extract(info, '$.exif.GPSInfo.GPSLongitudeDecimal') IS NOT NULL
      OR json_extract(info, '$.exif.GPSInfo.GPSLongitude[0]') IS NOT NULL
    )
  THEN COALESCE(
    json_extract(info, '$.exif.GPSInfo.GPSLongitudeDecimal'),
    (
      COALESCE(json_extract(info, '$.exif.GPSInfo.GPSLongitude[0]'), 0) +
      COALESCE(json_extract(info, '$.exif.GPSInfo.GPSLongitude[1]'), 0) / 60.0 +
      COALESCE(json_extract(info, '$.exif.GPSInfo.GPSLongitude[2]'), 0) / 3600.0
    ) * (CASE WHEN json_extract(info, '$.exif.GPSInfo.GPSLongitudeRef') = 'W' THEN -1 ELSE 1 END)
  )
  ELSE NULL END
) VIRTUAL;

CREATE INDEX IF NOT EXISTS "files_accountId_geo" ON "files" ("accountId", "geoLat", "geoLon");
