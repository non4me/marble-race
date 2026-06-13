# Deploying marble-race

The demo runs as a modular-monolith Go binary (`marbled`) plus Postgres, fronted
by the existing **Traefik** reverse proxy on Castle. Cloudflare proxies the
`*.troyanenko.com` wildcard, so it provides edge TLS, CDN, and managed WAF — no
separate `cloudflared` tunnel is used (Castle is reachable directly on 80/443,
matching how `dashboard.troyanenko.com` and the other services are exposed).

```
browser ──TLS──▶ Cloudflare edge ──▶ Castle :443 ──▶ traefik-www ──web net──▶ marbled:8080
                                                                              │
                                                                       postgres:5432 (private)
```

## Local smoke test

```bash
docker compose -f deploy/docker-compose.yml up --build
# open http://localhost:8080  — API, SPA, sim.wasm, money path → Postgres
docker compose -f deploy/docker-compose.yml down -v
```

## Castle deploy (production)

`marbles.troyanenko.com` already resolves via the proxied wildcard record, so no
DNS change is needed.

```bash
# 1. sync source (anchored excludes — bare "marbled" would drop cmd/marbled/)
rsync -az --delete \
  --exclude '.git' --exclude 'web/node_modules' --exclude 'web/dist' \
  --exclude 'web/public/sim.wasm' --exclude 'web/public/wasm_exec.js' \
  --exclude '*.tsbuildinfo' --exclude '/marbled' --exclude '/mr-replay' \
  ./ your-server:/opt/marble-race/

# 2. build + run (joins the external `web` network for Traefik)
ssh your-server "cd /opt/marble-race && \
  docker compose -f deploy/docker-compose.castle.yml up -d --build"

# 3. verify via the production URL (never localhost)
curl -s -o /dev/null -w '%{http_code}\n' https://marbles.troyanenko.com/api/health
```

### Load-bearing Traefik labels

Set in `docker-compose.castle.yml`; each can cause a silent 504 if wrong (see
`project/dashboard_traefik_labels.md` in memory):

| label | why |
|-------|-----|
| `traefik.docker.network=web` | marbled is on two networks; pin routing to `web` |
| `tls.certresolver=cloudflare` | the only ACME (DNS-01) resolver Castle defines — `le` does not exist |
| `routers.marbles.priority=100` | beat the catch-all `*.troyanenko.com` wildcard router |

### Teardown / rollback

```bash
ssh your-server "cd /opt/marble-race && docker compose -f deploy/docker-compose.castle.yml down"
# add -v to also drop the Postgres volume
```

## Optional Cloudflare hardening (Zero Trust dashboard)

These are account-level changes in the Cloudflare dashboard (one.dash.cloudflare.com),
not in this repo. Apply if the demo should be gated / rate-limited:

- **Access policy** — Zero Trust ▸ Access ▸ Applications ▸ Add self-hosted app
  for `marbles.troyanenko.com`, policy = email OTP (allowlist your address).
  Gates the whole site behind a one-time-code login.
- **Rate limiting** — Security ▸ WAF ▸ Rate limiting rules: limit
  `POST /api/bets` (e.g. 30 req/min per IP) to blunt bet spam.
- **Managed WAF** — already on via the orange-cloud proxy; no action needed.

Note: SSE (`/api/stream`) is a long-lived response. Cloudflare proxies it fine;
if an Access policy is added, the EventSource carries the `CF_Authorization`
cookie automatically.
