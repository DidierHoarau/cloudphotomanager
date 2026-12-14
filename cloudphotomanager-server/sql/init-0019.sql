-- Upgrade path for the login-code DDL shipped by @devopsplaybook.io/common-utils
-- 2.17.0. Databases that already applied init-0017.sql never re-run it, so the
-- index alone is replayed here (it is part of LOGIN_CODES_DDL_SQLITE, which
-- init-0017.sql mirrors verbatim for fresh installs).
-- Covers the rotation-grace lookup (codeHash = ? OR previousCodeHash = ?) and
-- APPROVE, whose OR branch otherwise falls back to a table scan. Additive: no
-- data backfill, and IF NOT EXISTS makes a fresh install where init-0017.sql
-- already created it a no-op.
CREATE INDEX IF NOT EXISTS "users_login_codes_previous_code_hash" ON "users_login_codes" ("previousCodeHash") WHERE "previousCodeHash" IS NOT NULL;
