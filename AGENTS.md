# AGENTS.md

This file provides context for AI coding agents working on this repository.

## Repository Overview

`cloudphotomanager` is a photo management application with four sub-projects:

- **cloudphotomanager-server** — Node.js/TypeScript backend (Fastify, SQLite/PostgreSQL, OpenTelemetry)
- **cloudphotomanager-web** — Nuxt 4 / Vue 3 frontend (Pico CSS, Pinia, axios)
- **cloudphotomanager-proxy** — Reverse proxy configuration
- **cloudphotomanager-tools** — Shell scripts for image/video processing

## Architecture

```
cloudphotomanager-server/src/   # Backend API server
cloudphotomanager-web/          # Frontend SPA (Nuxt 4)
cloudphotomanager-proxy/        # Nginx/Caddy proxy config
cloudphotomanager-tools/        # Processing scripts (ffmpeg, ImageMagick)
```

## Key Conventions

### Sessions

`JWT_VALIDITY_DURATION` is 30 days (literal `2592000`, re-registered with
`addConfigField` so it survives `reload()`). The app has no absolute cap: the
custom `users/Auth.ts` signs `exp = now + JWT_VALIDITY_DURATION`, slides the
httpOnly cookie server-side at half-life and never enforces the inherited
`JWT_SESSION_MAX_DURATION` field. Keep the deviation in sync with the
[session policy](https://github.com/devopsplaybook-io/common-utils/blob/main/docs/auth-session-policy.md)
and the literal assertions in `Config.spec.ts`. common-utils is on `^2.25.0`
for the cross-device login-code toolkit (`LoginCodesRoutes`,
`createLoginCodesStoreCommonUtils`, the `LOGIN_CODE_*` config fields); the
session deviation above is still intentional and unchanged. From 2.20.0 the
`LOGIN_CODE_GRACE_SECONDS` default is 30 (was 60) and the effective grace is
clamped to `min(grace, rotationSeconds)`, so `LoginCodesBuildSettings` reports
`graceSeconds: 30` for this app's 30-second rotation. From 2.25.0 the library's
DB spans follow `DB_TELEMETRY_MODE` (default `parented`): a DB call with no
parent span is no longer traced unless it is slow or fails.

`COOKIE_SECURE` (`auto`/`true`/`false`) controls the `Secure` attribute and the
`__Host-token` cookie name; the server reads and clears both `__Host-token` and
the legacy `token` so a policy change does not strand sessions. `SETUP_TOKEN`
optionally gates the first-admin bootstrap on an `x-setup-token` header.

### Login with a code

The cross-device "login with a code" routes are mounted at
`/api/users/login-codes` only when `LOGIN_CODE_ENABLED` is true at boot
(`cloudphotomanager-server/src/users/LoginCodes.ts`). The approved `POST /poll`
response keeps the JWT out of the JSON body: a scoped `onSend` hook writes it
to the same signed httpOnly session cookie the password login uses (`token`, or
`__Host-token` when `COOKIE_SECURE` resolves to Secure) and leaves a constant
sentinel in the body. The web never reads or stores a token for this flow —
after approval it reloads the session from the cookie.

`sql/init-0017.sql` mirrors `LOGIN_CODES_DDL_SQLITE` verbatim and
`Migrations.spec.ts` asserts it. When a common-utils update changes that DDL,
refresh 0017 for fresh installs **and** add a new `init-NNNN.sql` with the
delta only: the runner skips files at or below the recorded `db_version`, so an
edited migration never reaches existing databases.


### CSS Centralization (cloudphotomanager-web)

CSS design tokens are centralized in `cloudphotomanager-web/assets/css/variables.css`. All components and CSS files must use these variables instead of hardcoded values.

Token categories:

- `--color-*` — Color tokens (primary, text, border, background, status, accent, neutral, surfaces/code/toast, overlay/shadow, map/Leaflet)
- `--space-*` — Spacing tokens (em-based: xs, sm, md, base, xl, 2xl, 3xl, 4xl)
- `--font-*` — Font size tokens (em-based: xs, sm, base, body, lg, xl)
- `--icon-size-*` — Icon size tokens (em-based: sm, md, lg, xl)
- `--badge-padding-*` — Badge padding tokens (`--badge-padding-block`, `--badge-padding-inline`, shorthand `--badge-padding`)
- `--content-max-width`, `--card-min-width`, `--thumb-size-*` — Layout sizing tokens
- `--map-*` — Leaflet control, attribution, tooltip and marker sizing tokens
- `--radius-*` — Border radius tokens (px-based: sm, md, lg, full)
- `--breakpoint-*` — Documented breakpoint scale in em (`30em` = 480px, `37.5em` = 600px, `40em` = 640px, `56.25em` = 900px). CSS custom properties cannot be used inside `@media` conditions, so `@media` queries use the literal em values matching these tokens.

Raw `rgba(...)`/hex color literals, one-off icon/badge sizes and px-based media breakpoints belong in `variables.css` tokens, not in components or pages.

Import chain:

1. `main.css` — Root import file, loads all CSS in order
2. `variables.css` — Design tokens (always after framework imports)
3. `shared.css` — Shared component styles using variables
4. `dialog.css` — Dialog component styles using variables

Dark mode is applied by `services/ThemeService.ts`, which sets `document.documentElement[data-theme]` (`"light"` or `"dark"`). `variables.css` overrides only color tokens under `:root[data-theme="dark"]`; components must use those tokens (or `:root[data-theme="dark"]` selectors when a structural override is unavoidable) and must never use `@media (prefers-color-scheme)`.

Never redefine Pico CSS framework variables (e.g. `--pico-*`). Custom variables fill gaps the framework doesn't cover.

### Build and Verification

After every code change, the LLM must verify that all three pass with 0 errors:

```bash
# Build (TypeScript compile, then type-check of the spec files)
cd cloudphotomanager-server && npm run build

# Linter (oxlint, default recommended preset)
cd cloudphotomanager-server && npx oxlint src/

# Tests (Jest with @swc/jest transform and v8 coverage)
cd cloudphotomanager-server && npm test

# Web gates (Nuxt 4 frontend)
cd cloudphotomanager-web && npm run lint
cd cloudphotomanager-web && npm test
cd cloudphotomanager-web && npm run generate
```

All three commands must pass before the task is considered complete.

After any dependency change, run `npm audit --omit=dev` in `cloudphotomanager-server`, `cloudphotomanager-web` and the root, and confirm no new advisories appear (accepted risks are recorded in the README "Dependency security notes" section).
