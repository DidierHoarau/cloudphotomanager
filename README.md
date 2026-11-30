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
- **`archiver` → `readdir-glob` → `minimatch` (server production, 3 moderate — accepted, no fix available)**: [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) is only patched in `minimatch` >= 11.0.1, which `archiver` 8 does not allow (`readdir-glob` 3 pins `minimatch` ^10.2.2). The advisory covers amplification of user-supplied glob patterns; bulk download adds files with `archive.file()` per path and never calls `glob()`/`directory()`, so no application path passes a pattern to it. `npm audit --omit=dev` reports exactly these 3 moderate findings (`archiver`, `readdir-glob`, `minimatch`) and no high or critical.
- **`follow-redirects` (resolved)**: 1.16.2 (web) / 1.16.3 (server) via axios 1.21.1 in both workspaces clears [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p); no `follow-redirects` finding remains in either workspace.
- **Web production chain (`minimatch`, 9 moderate — accepted, no fix available)**: `npm audit --omit=dev` in `cloudphotomanager-web` reports 9 moderate findings, all [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) reached through `nuxt` → `@nuxt/nitro-server` → `nitropack` → `archiver` → `readdir-glob` → `minimatch`. `nuxt` is a devDependency of the application but enters the production graph through the `nuxt` peer dependency of `@devopsplaybook.io/common-web`, so npm audits the whole build chain as production even though the image ships only the static `.output/public` bundle. 8 of the 9 were already present before this update (`nuxt` 4.6.4 / `nitropack` 2.13.6); the 9th node is `@nuxt/nitro-v3-server` 4.7.1, the Nitro v3 builder package Nuxt 4.7 installs but does not use unless a `nitro` dependency is added — the application stays on the Nitro v2 builder, so it is never bundled. `readdir-glob` 3 pins `minimatch` ^10.2.2, so no `archiver` release accepts a patched `minimatch`; the only `npm audit fix --force` remedy is a `nuxt` downgrade.
- **Web dev-only advisories (not shipped to production)**: the web full audit adds 4 more moderate findings, all the same [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) reached through `@vue/test-utils` → `js-beautify` → `editorconfig`/`glob` → `minimatch` (test tooling only). Total web full audit: 13 moderate, no high or critical (12 before this update — the +1 is the `@nuxt/nitro-v3-server` node above). Nuxt 4.7 no longer installs `@nuxt/devtools` and `nitropack` 2.14 dropped `ioredis`, so both left the tree. Updating to Vitest 5 earlier removed the former `tinypool` criticals and the `@vitest/mocker` moderate of Vitest 3/4. Neither dev-only finding affects the built application image; they are revisited when those stacks release fixes.
- **Server dev-only advisories (not shipped to production)**: the server's full audit reports 20 moderate findings (unchanged by this update): the `jest` → `test-exclude` → `glob`/`minimatch` chain, carrying [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) and [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) (`glob` AbortSignal cancellation bypass), with no fixed release available for the `jest` 30 chain. The production audit (`npm audit --omit=dev`) is the 3 moderate `archiver` findings above.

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
