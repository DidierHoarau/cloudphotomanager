# cloudphotomanager

CloudPhotoManager is a self-hosted free and open source photo managegement tool. Photos and videos are not stored directly in the application, they are stored on 3rd party storage providers that the application needs to be connected to.

![](docs/images/cloudphotomanager_preview.png?raw=true)

# Features

- Supported Storage Providers: OneDrive, AWS S3, Local Drive
- Organize Photos by Folders
- Multiple users to be able to shared some folder to some users
- Duplicate review: exact-hash groups load progressively past the first page ("showing N of M"), with a keep-best suggestion (resolution, file size, capture date, folder depth) that can be overridden, a side-by-side compare dialog, group and cross-group selection, bulk "Move to Trash" with a path/count confirmation and inline Undo, and a persisted "keep both / not duplicates" ignore list that removes groups from the list, badges and counts until restored
- Favorites: mark keepers from the viewer, filter the gallery and the search by favorites
- Faceted search: filter by media type (photos/videos/RAW), folder subtree, has-location, favorites and outtakes
- Label browsing: click the classification labels detected on your photos to search them
- Search results support selection and the same bulk actions as the gallery (trash/download/move), with the folder path shown on each result
- Geo map: browse geo-tagged photos on a world map, reachable from a Map tab and "Show on map" entry points in the File Info dialog and the fullscreen viewer
- Place names: photos are reverse-geocoded locally at sync time from a bundled GeoNames dataset (no external geocoder); the File Info dialog, metadata dialog and map cells show the nearest city/region/country, and a place filter — plus free-text place matching such as `Brittany 2024` — narrows the search. See [docs/geocoding.md](docs/geocoding.md)
- Accessible map: zoom-adaptive grid clustering, keyboard and screen-reader reachable cells named after their place, an "Open in search" link to the filtered results, and `?accountId&lat&lon&zoom` deep links that preserve the map view across navigation
- Search precision: inclusive same-day date ranges in your timezone, sort by capture date/filename/size, an explicit "Showing X of Y" with 5,000-result pages and "Load more" instead of silent truncation, and a filterable label list (up to 500 labels)
- Trash: deletes move files to a restorable Trash (30 days retention, automatic purge), with restore and permanent delete
- Timeline: browse the whole library by month across folders
- Sync notification center: the header sync icon opens a panel summarizing failed actions (with plain-language causes and suggested fixes), recently completed operations and queue activity, linking to the full failure list in Settings → Sync
- Out-of-band webhook on persistent failure: when a file reaches the sync retry cap (5 consecutive failures), an optional `POST` notification is sent to `SYNC_FAILURE_WEBHOOK_URL` with the file, the operation and the likely cause
- Plain-language sync failures: recurring technical errors are translated into user-actionable causes on the failure cards, and gallery items stuck at the retry cap show an explicit "Preview unavailable" state instead of an eternal "Syncing" placeholder
- Download the original file from the fullscreen viewer or the File Info dialog
- Bulk download a selection of gallery items as a zip archive
- Read-only share links (optional expiry, revocable) for a folder subtree, usable without an account

# Sessions

- Login issues a JWT stored in a signed httpOnly cookie that is valid for `JWT_VALIDITY_DURATION` seconds (default: `2592000`, i.e. 30 days; overridable via environment variable or configuration file).
- The cookie is persistent (`Max-Age` aligned with the JWT validity), so it survives closing and re-opening the browser without a new login.
- Sessions are renewed automatically while the application is used: the server re-issues the token once it is older than half of its validity, and a tab left open also renews the cookie daily.
- Sessions survive an application restart as long as the `/data` volume (which holds the database containing the JWT signing key) is persistent.
- Logout, password changes, permission changes and user deletion revoke the user's sessions server-side (the JWT carries a token version checked against the database on every request): every previously issued token, including copies, stops working at the next request.
- Users and permissions are reloaded on every request, so a deleted user or a demoted admin loses access immediately.
- Over HTTPS the cookie is issued with the `__Host-` prefix (`__Host-token`) and the `Secure` attribute; the server also reads and clears the legacy `token` cookie during the transition. `COOKIE_SECURE` controls this:
  - `auto` (default): `Secure` + `__Host-` are used when the request reached the server over HTTPS (direct TLS or a trusted proxy setting `X-Forwarded-Proto: https`); plain-HTTP deployments keep the legacy cookie so development keeps working.
  - `true`: always set `Secure` + `__Host-`. Use this behind a TLS-terminating proxy that does not forward `X-Forwarded-Proto`.
  - `false`: never set `Secure`. Only for plain-HTTP deployments; never use it on the public internet.
- The first-run admin bootstrap is race-safe: a conditional insert guarantees at most one initial admin even under concurrent requests. Set `SETUP_TOKEN` to additionally require an `x-setup-token` header on the one-time admin creation call (compared in constant time); leave it empty to keep the default behaviour.
- Login attempts are throttled per user with exponential backoff (bounded to 15 minutes); unknown usernames take a dummy password check so response timing does not reveal whether an account exists.
- This is the deviation listed in the [session policy](https://github.com/devopsplaybook-io/common-utils/blob/main/docs/auth-session-policy.md): a 30-day sliding cookie session with **no absolute cap** (`users/Auth.ts` signs `exp = now + JWT_VALIDITY_DURATION` and re-issues the cookie server-side; the inherited `JWT_SESSION_MAX_DURATION` field is never enforced). `Config.spec.ts` pins the literal effective values.

# Media access

- Thumbnails and previews are not served from a public static tree. The API mints short-lived HMAC-signed URLs (`file.thumbnailUrl`, `file.previewUrl`, `file.videoPreviewUrl`) bound to the account, file, asset and subject.
- Every media request re-checks the live session and folder permission (or the live share link), so revoking a grant, a share, or a session stops serving already-delivered URLs.
- URLs are valid for `MEDIA_URL_TTL_SECONDS` (default `3600`) and bucket-aligned so repeated listings reuse the same URL; browsers cache each asset for at most `MEDIA_CACHE_SECONDS` (default `300`). Both can be overridden by environment variable.

# Identifier opacity

- File and folder IDs are deterministic (md5 of the account path), but they are never exposed as an access control: media URLs are HMAC-signed and every API route validates the session, the account boundary and the folder permission before returning data.

# Dependency security notes

`npm audit` state that is intentionally accepted, and why:

- **S3 SDK (resolved)**: the S3 account implementation (`cloudphotomanager-server/src/accounts/awsS3/`) uses `@aws-sdk/client-s3` v3, and `aws-sdk` v2 is no longer a dependency. v3 validates the S3 region parameter, clearing [GHSA-j965-2qgj-vjmq](https://github.com/advisories/GHSA-j965-2qgj-vjmq), and does not bundle the vulnerable `uuid`, clearing [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq). The server production audit reports no high or critical finding.
- **`ws` HIGH (resolved)**: `@fastify/websocket` 11.3.8 resolves `ws` 8.23.4 (raised from 8.23.1 by the transitive refresh of this update), clearing [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) (unbounded automatic pong responses, a memory-exhaustion DoS reachable through the runtime `/api/sync` WebSocket) and the four advisories published against 8.23.1 — [GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234) (memory exhaustion via retained backing buffers), [GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr) (uncaught `TypeError` on frame parsing), [GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w) (unaborted decompression after the payload limit) and [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525) (event-loop blocking on frame parsing). No `ws` finding remains in `npm audit --omit=dev`.
- **`tar` HIGH (resolved)**: `node-gyp` and `node-addon-api` were declared runtime dependencies although they are only build tooling; `node-gyp` pulled `tar` 7.5.22 into the production tree ([GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm) plus the symlink/PAX advisory cluster). Both were removed from `dependencies` (`node-addon-api` remains only transitively through `bcrypt`/`better-sqlite3`, with no advisory), so `tar` left the server production tree and the server `npm audit --omit=dev` now reports 0 high and 0 critical.
- **`archiver` → `readdir-glob` → `minimatch` (server production, 3 moderate — accepted, no fix available)**: [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) is only patched in `minimatch` >= 11.0.1, which `archiver` 8 does not allow (`readdir-glob` 3 pins `minimatch` ^10.2.2); [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) (`minimatch.escape()` output mismatch) is fixed in the same range. The glob-amplification advisory covers amplification of user-supplied glob patterns; bulk download adds files with `archive.file()` per path and never calls `glob()`/`directory()`, so no application path passes a pattern to it. `npm audit --omit=dev` reports exactly these 3 moderate findings (`archiver`, `readdir-glob`, `minimatch`) and no high or critical.
- **`follow-redirects` (resolved)**: 1.16.3 in both workspaces via axios 1.23.0 clears [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p); no `follow-redirects` finding remains in either workspace.
- **Fastify core (resolved)**: `fastify` 5.12.9 cleared the four advisories fixed in that patch release — [GHSA-xf8g-mcp2-r5vm](https://github.com/advisories/GHSA-xf8g-mcp2-r5vm) (authentication bypass when a client disconnects during an async hook), [GHSA-5jx6-q7gq-p2vm](https://github.com/advisories/GHSA-5jx6-q7gq-p2vm) (memory amplification from tiny body chunks), [GHSA-fqjj-x8w6-f5vq](https://github.com/advisories/GHSA-fqjj-x8w6-f5vq) (uncaught exception on `handlerTimeout` with pending hooks) and [GHSA-5qj4-j8jg-phhx](https://github.com/advisories/GHSA-5qj4-j8jg-phhx) (`$id` header-schema validation bypass). The first three are reachable through this server's authenticated routes and `handlerTimeout`; no migration was required (patch release). `fastify` 5.12.10 additionally clears [GHSA-7qrp-hgc9-5878](https://github.com/advisories/GHSA-7qrp-hgc9-5878) (CVE-2026-154395, high: an HTTP/2 `RST_STREAM` during an `await` before a stream payload leaks the payload — file descriptor and memory — for routes such as the media download and archive endpoints). This server boots `Fastify({ trustProxy: "loopback" })` without `http2`, so it was not exposed to that advisory; the patch is taken anyway and required by `@devopsplaybook.io/common-utils` 2.25.0.
- **Web production chain (`tar` high + 11 moderate — build-only, documented, no non-breaking fix)**: `npm audit --omit=dev` in `cloudphotomanager-web` reports 1 high and 11 moderate findings. The high is `tar` 7.5.24 <= 8.0.1 ([GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm) plus the symlink/PAX cluster) reached through `nuxt` → `@nuxt/nitro-server` → `nitropack` → `@vercel/nft` → `@mapbox/node-pre-gyp` 2.0.3 → `tar ^7.4.0`; the 11 moderate are the `nuxt`/`nitropack` build chain (`nuxt`, `@nuxt/nitro-server`, `@nuxt/nitro-v3-server`, `@nuxt/vite-builder`, `@nuxt/vite-server`, `nitropack`, `@vercel/nft`, `glob`, `archiver`, `readdir-glob`, `minimatch`). The transitive refresh of this update cleared the `node-forge` high (certificate-signature and name-constraint bypass cluster, now 1.7.0) and the `terser` moderate (now 5.51.4) from this chain. No non-breaking fix exists for `tar`: only `tar` >= 8.0.2 is patched, and the latest `@mapbox/node-pre-gyp` 2.0.3 still pins `tar ^7.4.0`, so clearing it needs a semver-major override of a build tool. The whole chain is build-only: `nuxt` is a devDependency of the application but enters the production graph through the `nuxt` peer dependency of `@devopsplaybook.io/common-web`, and the image ships only the static `.output/public` bundle, so none of it is reachable at runtime. Revisit when upstream ships a patched `tar` 7.x or a `node-pre-gyp` release accepts `tar` 8.
- **Web dev-only advisories (resolved)**: the web full audit now reports the same 12 findings as the production audit (11 moderate + 1 high): the transitive refresh cleared the [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) chain reached through `@vue/test-utils` → `js-beautify` → `editorconfig`/`glob` → `minimatch` (test tooling only).
- **Server dev-only advisories (not shipped to production)**: the server's full audit reports 20 moderate findings, 0 high and 0 critical: the `jest` → `test-exclude` → `glob`/`minimatch` chain, carrying [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) (`glob` AbortSignal cancellation bypass) and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), with no fixed release available for the `jest` 30 chain. The production audit (`npm audit --omit=dev`) is the 3 moderate `archiver` findings above.
- **Production image (dev toolchain not shipped)**: the `Dockerfile` builds the server with `npm ci` and `npm run build`, then runs `npm prune --omit=dev` before the `node_modules` copy, so the runtime image ships production dependencies only — `jest`, `typescript`, `oxlint`, `tsx`, `node-gyp` and `tar` are no longer included. `sharp`, `better-sqlite3`, `bcrypt` and `ws` still load after the prune.

# Installation

The only supported way to setup the application is with Docker containers.

[https://hub.docker.com/r/didierhoarau/cloudphotomanager]

## Kubernetes Setup

The following basic configuration can be used to setup the application on Kubernetes:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cloudphotomanager
  labels:
    app: cloudphotomanager
spec:
  replicas: 1
  selector:
    matchLabels:
      app: cloudphotomanager
  template:
    metadata:
      labels:
        app: cloudphotomanager
    spec:
      priorityClassName: high-priority
      containers:
        - image: didierhoarau/cloudphotomanager:latest
          name: cloudphotomanager
          env:
            # Storage provider credentials
            - name: ONEDRIVE_CLIENT_ID
              value: ... # Only needed for OneDrive
            - name: ONEDRIVE_CLIENT_SECRET
              value: ... # Only needed for OneDrive
            - name: ONEDRIVE_CALLBACK_SIGNIN
              value: ... # Only needed for OneDrive
            - name: AWS_ACCESS_KEY_ID
              value: ... # Only needed for S3
            - name: AWS_SECRET_ACCESS_KEY
              value: ... # Only needed for S3
            - name: AWS_DEFAULT_REGION
              value: ... # Only needed for S3
            # Sync and scheduling (optional; defaults shown)
            - name: AUTO_SYNC
              value: "Y" # Set to "N" to disable automatic background sync
            - name: SYNC_FAILURE_WEBHOOK_URL
              value: "" # Optional webhook URL notified when a file reaches the sync retry cap
            # Session (optional; default shown)
            - name: JWT_VALIDITY_DURATION
              value: "2592000" # Session validity in seconds (30 days); renewed automatically while in use
            - name: COOKIE_SECURE
              value: "auto" # auto|true|false: Secure + __Host- cookie over HTTPS
            - name: SETUP_TOKEN
              value: "" # Optional shared secret required (x-setup-token) for the first admin creation
            - name: MEDIA_URL_TTL_SECONDS
              value: "3600" # Lifetime of signed media URLs
            - name: MEDIA_CACHE_SECONDS
              value: "300" # Browser cache lifetime for media assets
            - name: SOURCE_FETCH_FREQUENCY
              value: "1800000" # Base sync interval in milliseconds (30 min)
            - name: SOURCE_FETCH_FREQUENCY_DYNAMIC_MAX_FACTOR
              value: "6" # Max multiplier applied to dynamic sync backoff
            - name: CRON_METRIC_REFRESH
              value: "*/15 * * * *" # Cron schedule for metric refresh
            - name: CRON_SCAN_DEEP
              value: "0 0 * * *" # Cron schedule for deep thumbnail/preview scan
            # Database and media processing (optional; defaults shown)
            - name: DATABASE_ASYNC_WRITE
              value: "false" # Enable async SQLite writes (faster, less durable)
            - name: VIDEO_PREVIEW_WIDTH
              value: "900" # Width in pixels for generated video previews
            # Image classification (optional; defaults shown)
            - name: IMAGE_CLASSIFICATION_ENABLED
              value: "true"
            - name: IMAGE_CLASSIFICATION_MODEL
              value: "Xenova/mobilenet_v2_1.0_224" # HuggingFace ONNX model
            - name: NODE_MAX_OLD_SPACE_SIZE
              value: "448" # V8 old-space cap (MiB); must stay below the memory limit
            # OpenTelemetry configuration (optional)
            - name: OPENTELEMETRY_COLLECTOR_HTTP_TRACES
              value: "" # Set to your OpenTelemetry traces endpoint
            - name: OPENTELEMETRY_COLLECTOR_HTTP_METRICS
              value: "" # Set to your OpenTelemetry metrics endpoint
            - name: OPENTELEMETRY_COLLECTOR_HTTP_LOGS
              value: "" # Set to your OpenTelemetry logs endpoint
            - name: OPENTELEMETRY_COLLECTOR_EXPORT_LOGS_INTERVAL_SECONDS
              value: "60"
            - name: OPENTELEMETRY_COLLECTOR_EXPORT_METRICS_INTERVAL_SECONDS
              value: "60"
            - name: OPENTELEMETRY_COLLECT_AUTHORIZATION_HEADER
              value: "" # Optional authorization header for OpenTelemetry collector
          resources:
            limits:
              memory: 1Gi
              cpu: 1
            requests:
              memory: 256Mi
              cpu: 100m
          volumeMounts:
            - mountPath: /data
              name: pod-volume
      volumes:
        - name: pod-volume
          persistentVolumeClaim:
            claimName: cloudphotomanager
---
apiVersion: v1
kind: Service
metadata:
  name: cloudphotomanager
spec:
  ports:
    - name: tcp
      port: 80
      targetPort: 80
  selector:
    app: cloudphotomanager
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: cloudphotomanager
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 100Gi
```

## CORS

Cross-origin access is disabled by default: the bundled web front-end is
served from the same origin as the API. Set `CORS_POLICY_ORIGIN` to a
comma-separated list of explicit origins (for example
`https://photos.example.com`) when the front-end is served from another
origin. Requests carry credentials, so `*` is rejected and ignored (CORS stays
disabled) instead of being passed to the browser.

## Resource sizing

Image classification (ONNX Runtime via `@huggingface/transformers`) loads a
model and decoded pixels, and it runs alongside nginx, sharp/libvips and pm2 in
the same container. Size the container for that:

| Resource                           | Value                         |
| ---------------------------------- | ----------------------------- |
| Container memory limit             | `1Gi`                         |
| Container memory request           | `256Mi`                       |
| Main Node heap cap                 | `448` MiB (`NODE_MAX_OLD_SPACE_SIZE`) |
| Classification worker heap cap     | `256` MiB (`IMAGE_CLASSIFICATION_WORKER_HEAP_MB`) |

The two V8 old-space caps (448 + 256 = 704 MiB) stay well below the 1 Gi limit,
leaving roughly 300 MiB for native allocations (nginx, sharp-libvips, ONNX
Runtime, pm2). Keep the heap cap strictly below the memory limit so Node runs
garbage collection instead of being OOMKilled. Larger models (e.g.
`Xenova/vit-base-patch16-224`, ~340 MB) need a larger limit and heap. The
server starts with `autorestart: true`, so a crashed API process is restarted
instead of taking the container down, and classification inference runs off the
main event loop so a burst of images does not block API requests.

