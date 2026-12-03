# Deployments

Feedwatcher can be deployed with Docker Images.

Examples of deployments are provided for

- [docker-compose](docker-compose)
- [kubernetes](kubernetes)

## Resource sizing

Image classification is enabled by default: ONNX Runtime loads a model (tens to
hundreds of MB depending on the model) and decodes pixels, in the same container
as nginx, sharp/libvips and pm2. The bundled Kubernetes manifest therefore sizes
the container at a **1 Gi memory limit / 256 Mi request** and caps the V8 heap:

| Heap cap                        | Value                              |
| ------------------------------- | ---------------------------------- |
| Main Node process               | `448` MiB (`NODE_MAX_OLD_SPACE_SIZE`, read by `docker-config/ecosystem.config.js`) |
| Classification worker isolate   | `256` MiB (`IMAGE_CLASSIFICATION_WORKER_HEAP_MB`) |

448 + 256 = 704 MiB of V8 old-space under a 1 Gi container leaves roughly
300 MiB for native memory (nginx, sharp-libvips, ONNX Runtime, pm2). The heap
cap must stay strictly below the container limit: a process that touches its
cgroup limit is OOMKilled, whereas one that reaches its V8 cap just runs
garbage collection. The previous pairing (an 8 GiB heap cap inside a 500 Mi
container) guaranteed an OOMKill as soon as classification allocated the model.

Classification inference runs in a `worker_threads` worker behind a bounded
queue, so a burst of images no longer blocks the event loop: API requests stay
responsive. On a single CPU the throughput is still bounded (the worker shares
the core), but the API loop keeps serving. The worker is idle-released after
10 minutes and reloads the model from cache on the next use.

Both knobs are overridable: `NODE_MAX_OLD_SPACE_SIZE` (main process, consumed by
the pm2 config) and `IMAGE_CLASSIFICATION_WORKER_HEAP_MB` (worker
`resourceLimits`). The docker-compose example sets no memory limit, so it has no
mismatch to fix, but the same sizing advice applies when a limit is added.

## HTTPS and session cookies

The session cookie is hardened for HTTPS deployments. `COOKIE_SECURE` selects the
policy:

| `COOKIE_SECURE` | Behaviour |
| --------------- | --------- |
| `auto` (default) | Set the `Secure` attribute and the `__Host-` cookie prefix (`__Host-token`) when the request reached the server over HTTPS — direct TLS or a trusted proxy that sets `X-Forwarded-Proto: https`. Plain-HTTP requests keep the legacy `token` cookie. |
| `true` | Always use `Secure` + `__Host-`. Choose this behind a TLS-terminating proxy that does not forward `X-Forwarded-Proto`. |
| `false` | Never use `Secure`. Development / plain-HTTP only. |

The server reads and clears both `__Host-token` and the legacy `token` cookie, so
switching policies does not log existing users out permanently. If you terminate
TLS in front of the app (ingress, load balancer, reverse proxy), make sure the
proxy forwards `X-Forwarded-Proto: https`, otherwise leave the default `auto` and
set `COOKIE_SECURE=true` explicitly.

`SETUP_TOKEN` optionally protects the one-time first-admin bootstrap: when set,
the initial admin creation call must send the same value in the `x-setup-token`
header (compared in constant time). Leave it empty for the default behaviour.
