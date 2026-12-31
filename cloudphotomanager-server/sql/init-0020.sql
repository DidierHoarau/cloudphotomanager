-- Upgrade path for the login-code DDL shipped by @devopsplaybook.io/common-utils
-- 2.20.0. Databases that already applied init-0017.sql never re-run it, so the
-- index alone is replayed here (it is part of LOGIN_CODES_DDL_SQLITE, which
-- init-0017.sql mirrors verbatim for fresh installs).
-- Covers the bounded lazy cleanup delete on "createdAt", throttled to once per
-- 60 s per route instance. Additive: no data backfill, and IF NOT EXISTS makes
-- a fresh install where init-0017.sql already created it a no-op.
CREATE INDEX IF NOT EXISTS "users_login_codes_created_at" ON "users_login_codes" ("createdAt");
