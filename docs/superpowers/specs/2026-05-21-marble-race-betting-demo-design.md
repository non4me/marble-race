# Marble Race Betting — Demo Implementation Design

**Date:** 2026-05-21
**Status:** approved
**Basis:** `docs/marble-race-betting.spec.md` (platform-agnostic spec) + `docs/marble-race-betting.implementation-notes.md` (production stack notes)
**Scope decision:** play-money **demo**, **full system as a phased roadmap**, deployed on Castle VPS behind **Cloudflare One** (Tunnel + Access + WAF).

## Decisions (locked)

| Question | Decision | Consequence |
|---|---|---|
| Cloudflare role | **Edge in front of server** | App runs on Castle; CF One = Tunnel + Access + WAF/CDN. No Workers/D1/DO. |
| Target | **Play-money demo** | Drop KYC, self-exclusion (CRG/OASIS), stake-tax, HSM, GLI/BMM certification. Keep provably-fair commit/reveal. |
| Plan scope | **Full phased roadmap** | All surviving modules sequenced into phases 0–9. |
| Architecture weight | **A — modular monolith (Go)** | One binary, internal packages = bounded contexts, in-process event bus. No NATS/gRPC/microservices. |

## Architecture (modular monolith)

Single Go binary `marbled`. Internal packages mirror the spec's bounded contexts and talk through Go interfaces + an in-process typed event bus. The module **seams** are preserved so the system can later split into the implementation-notes microservices if it ever goes real-money.

```
cmd/marbled/         main: wiring, HTTP+WS server, round-clock (single leader goroutine)
cmd/mr-replay/       CLI: deterministic race replay for provably-fair verification
internal/
  domain/   value types: Money, MarbleID, RoundID, BetID, OddsValue, Seed, Selection
  bus/      in-process pub/sub (channels); subjects mirror spec event names
  round/    Round Lifecycle: state machine + scheduler + seed commit/reveal
  sim/      PURE deterministic simulator: Simulate(desc, seed) Outcome; ChaCha20 RNG, fixed 240Hz step
  markets/  Markets catalog (static defs) + selection->outcome resolvers
  odds/     Monte-Carlo priors (boot) + per-race conditioning + in-running ticks
  bet/      bet gateway: validation, idempotency, slippage, bet_ledger
  settle/   settlement engine: outcome timeline -> BetSettled
  wallet/   play-money Available/Reserved + wallet_ledger
  limits/   light responsible-gambling (single-bet max, session cap) — demo level
  audit/    append-only hash-chained log (kept: this IS provably-fair + integrity)
  store/    Postgres (pgx) + migrations
  api/      HTTP handlers + WebSocket hub (JSON for demo)
  config/   feature flags, demo config
web/        React + Vite + TS SPA: Zustand stores, 2D-canvas race, bet slip, wallet, verifier
```

### Data flow

1. Round-clock (single leader goroutine) drives the Round state machine and emits `RoundStateChanged` on the bus.
2. `odds` recomputes on round/odds-tick events; `api` hub pushes round-state/odds/playback frames to WebSocket clients.
3. Bet `POST` → `bet` module runs the one multi-table transaction in Postgres (`SELECT FOR UPDATE wallet` → insert `bet_ledger` → debit wallet → insert `wallet_ledger` → append `audit_log`) → emits `BetAccepted`.
4. On `BETTING_CLOSED` → `sim.Simulate` (pure) → store outcome → `RACING` reveals the timeline paced to Virtual Race Time → `settle` resolves bets at FINISH (and checkpoints in Phase 8) → `SETTLED` reveals `server_seed`.

### Determinism contract

- `sim.Simulate(desc, seed)` is a **pure function**: no wall-clock, no I/O, no global state.
- RNG: ChaCha20 keyed by `server_seed`; documented stream/skip rules.
- Fixed-step physics (240 Hz). `Position` value type hides the float representation so it can switch to fixed-point if a cert lab requires it.
- **Golden tests:** frozen `(track_version, seed) -> outcome.json` pairs in `testdata/golden`; any diff fails CI and forces a `track_version` bump.
- Same code compiles to WASM for the in-browser verifier (Phase 7).

### Storage (single Postgres)

Tables: `rounds`, `round_outcomes` (timeline JSONB + revealed seed + commit hash), `bets` (append-only), `wallets`, `wallet_ledger`, `audit_log` (`prev_hash` / `content_hash`). Advisory lock per `bettor_id` for wallet ops, per `round_id` for round transitions. **Dropped for demo:** Redis, S3/object storage, NATS.

### Real-time

WebSocket hub per session. Channels: round state, live odds, playback frames (paced to Virtual Race Time post-`BETTING_CLOSED`), wallet. JSON codec for demo (MessagePack deferred).

### Frontend

React + Vite + TypeScript + Zustand (`roundStore`, `bettingStore`, `walletStore`). A single `Connection` service: WebSocket-first, REST fallback, typed discriminated-union events. Race rendered on a 2D canvas/SVG first (lane interpolation between checkpoint events; Babylon.js deferred). HUD components: `RoundView`, `MarketsPanel`, `BetSlip` (odds pinned at selection; `ODDS_CHANGED` requires explicit reconfirm — never silent resubmit), `WalletWidget` (play-money balance + top-up), `HistoryScreen`, `VerifyPage` (WASM verifier).

## Deployment — Castle behind Cloudflare One

- Docker container (Go binary serves API+WS and the static React build) + Postgres container. Traefik labels per Castle convention: `docker.network=web`, `certresolver=cloudflare`, `priority=100`.
- `cloudflared` Tunnel: Castle → public hostname (e.g. `marbles.troyanenko.com`). WebSocket passes through the tunnel.
- Cloudflare **Access** (Zero Trust app) gates the demo by email/OTP (same pattern as the existing n8n CF Access setup). WAF managed rules + rate-limit on `POST /bet`.
- The actual Zero Trust config (existing tunnels + Access apps) is inspected via the existing Chrome session during Phase 9 so the new app fits what is already there.

## Phased roadmap

| Phase | Content | Exit criterion |
|---|---|---|
| **0 — Foundations + determinism** | repo, domain types, `sim` + ChaCha20 + 1 track, `mr-replay` CLI, golden tests, CI | `mr-replay` reproduces a race byte-identically; golden tests green |
| **1 — Round lifecycle** | state machine SCHEDULED→…→ARCHIVED, scheduler, seed commit/reveal, audit hash-chain | rounds cycle on the clock; seed commit pre-betting, reveal at SETTLED; chain verifies |
| **2 — Markets + Odds** | catalog (start WINNER + TOP_3), MC priors at boot, per-race conditioning, decimal odds + margin/floor | odds published per round; sum-of-implied ≈ 1+margin |
| **3 — Wallet + Bet gateway** | play-money wallet + ledger, bet-tx (idempotency, slippage, balance), typed rejection reasons | bet debits wallet atomically; idempotent retry; slippage rejects |
| **4 — Settlement** | PRE_RACE settle at SETTLED, void triggers, payout credit | spec Gherkin scenarios (winner/combo/void) become passing acceptance tests |
| **5 — Real-time API + WS** | WS channels (state, odds, paced playback), REST (bet + Idempotency-Key, history, wallet) | client receives full lifecycle + paced playback over WS |
| **6 — Frontend SPA** | Vite+React+Zustand, Connection service, 2D race, MarketsPanel, BetSlip (pinned odds + reconfirm), Wallet, History | full betting loop playable in browser |
| **7 — Provably-fair verifier** | sim→WASM, static verify page (commit-hash + reveal + byte-match) | external verify of a settled round in-browser matches published outcome |
| **8 — IN_RUNNING (stretch)** | CHECKPOINT_LEADER_k, checkpoint-time settlement, in-running odds ticks | checkpoint bet settles mid-race |
| **9 — Deploy** | Dockerize, Traefik labels, cloudflared tunnel, CF Access, WAF + rate-limit, healthchecks | demo reachable at public hostname behind Access; WS works e2e |

**Cross-cutting:** golden tests gate every phase touching `sim`; the spec's Gherkin scenarios form the integration suite; light structured logging.

## YAGNI — explicitly dropped for the demo

NATS, gRPC, microservices split, S3/object storage, Redis, KYC, CRG/OASIS self-exclusion, tax-reporter, HSM, Electron kiosk shell, MessagePack codec, multi-jurisdiction config, exotic markets (FORECAST / TRICAST / HEAD_TO_HEAD / SUM_TOP3_OU). Markets start with WINNER + TOP_3; more added only if cheap.

## Acceptance — what "done" means for the demo

A browser user, gated by Cloudflare Access, watches rounds cycle automatically; sees marbles, form, and live odds; places a play-money WINNER/TOP_3 bet with odds pinned at selection; watches the deterministic race play out; sees the bet settle and the wallet update; and can open a verifier page that re-runs the race from the revealed seed in-browser and confirms a byte-for-byte match against the published outcome.
