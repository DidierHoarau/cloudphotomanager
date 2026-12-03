# Deploying with Docker Compose

In the [cloudphotomanager] directory, you will find an example of deployment using Yaml files (with Kustomize)

To Launch the application in Docker with Docker Compose:

```bash
git clone https://github.com/DidierHoarau/cloudphotomanager
cd cloudphotomanager/docs/deployments/docker-compose/cloudphotomanager
docker compose up -d
```

## HTTPS and session cookies

The example runs plain HTTP, so the default `COOKIE_SECURE=auto` keeps the
legacy `token` cookie. When you put the container behind a TLS-terminating proxy
or ingress, forward `X-Forwarded-Proto: https` (or set `COOKIE_SECURE=true`) so
the hardened `__Host-token` cookie is issued. Optionally set `SETUP_TOKEN` to
require a matching `x-setup-token` header on the first admin bootstrap. See
[HTTPS and session cookies](../README.md#https-and-session-cookies).
