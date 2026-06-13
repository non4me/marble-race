# Marble Race Betting (Demo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a play-money demo of the marble-race betting system — deterministic provably-fair races, live odds, betting, settlement, wallet, and a browser UI — deployed on Castle behind Cloudflare One.

**Architecture:** Modular monolith in Go (`marbled`). Internal packages mirror the spec's bounded contexts and communicate via Go interfaces + an in-process event bus. A pure deterministic simulator (`internal/sim`) is the trust core; the same code compiles to WASM for an in-browser verifier. Postgres for transactional state. React + Vite SPA over WebSocket.

**Tech Stack:** Go 1.26, Postgres (pgx), chi router + gorilla/websocket, ChaCha20 (`golang.org/x/crypto/chacha20`), React 19 + Vite + TypeScript + Zustand, Docker + Traefik + cloudflared + Cloudflare Access.

---

## Conventions

- TDD: write failing test → run (red) → minimal impl → run (green) → commit. Table-driven Go tests.
- Each task ends with a commit. Commit messages: `feat(<module>): …`, `test(<module>): …`.
- `go test ./...` must stay green at every commit. The `sim` golden tests gate any change to `internal/sim`.
- Money is integer minor units (`Money int64`, e.g. grosze). Never floats for money.
- Run all Go commands with `/opt/homebrew/bin` on PATH.

## File map (created across phases)

- `go.mod`, `Makefile`
- `internal/domain/*.go` — value types (Money, MarbleID, RoundID, BetID, OddsValue, Seed, Selection, RoundState)
- `internal/sim/{track.go,rng.go,sim.go,outcome.go}` — pure simulator
- `cmd/mr-replay/main.go` — replay CLI
- `internal/bus/bus.go` — in-process pub/sub
- `internal/round/{state.go,lifecycle.go,scheduler.go}` — round state machine + clock
- `internal/audit/{chain.go}` — hash-chained log
- `internal/markets/{catalog.go,resolve.go}` — markets + resolvers
- `internal/odds/{montecarlo.go,odds.go}` — priors + decimal odds
- `internal/wallet/{wallet.go}` — play-money balances + ledger
- `internal/bet/{gateway.go,reject.go}` — bet acceptance + idempotency + slippage
- `internal/settle/{settle.go}` — settlement
- `internal/store/{db.go,migrations/*.sql}` — Postgres
- `internal/api/{http.go,ws.go,hub.go}` — REST + WebSocket
- `cmd/marbled/main.go` — wiring + server
- `web/` — React SPA
- `deploy/{Dockerfile,docker-compose.yml,traefik-labels,cloudflared}`

---

## Phase 0 — Foundations + determinism core

**Exit:** `mr-replay --seed S --track-version V` reproduces a race byte-identically; golden tests green.

### Task 0.1: Go module + domain value types
**Files:** Create `go.mod`, `internal/domain/types.go`, `internal/domain/types_test.go`
- [ ] Init module `github.com/vt/marble-race-betting`, Go 1.26.
- [ ] Test: `Money` add/sub never silently negative; `OddsValue` rounds to 2dp with floor 1.01; `Selection.Parse("WINNER:marble_3")` round-trips.
- [ ] Implement value types. Run `go test ./internal/domain/...` green. Commit.

### Task 0.2: Track geometry + ChaCha20 RNG
**Files:** Create `internal/sim/track.go`, `internal/sim/rng.go`, `internal/sim/rng_test.go`
- [ ] Define `Track{ID,Version, lanes, length, checkpoints []float64}`; one built-in `oval-v1`.
- [ ] `NewRNG(seed Seed) *RNG` over ChaCha20; test: same seed → same first N floats; different seed → different.
- [ ] Commit.

### Task 0.3: Pure simulator + Outcome
**Files:** Create `internal/sim/outcome.go`, `internal/sim/sim.go`, `internal/sim/sim_test.go`
- [ ] `RaceDescriptor{TrackID,TrackVersion,MarbleCount,Forms []int,FormDistID}`; `Outcome{Finish []MarbleID, Checkpoints [][]MarbleID, Timeline []Frame}`.
- [ ] `Simulate(desc, seed) Outcome` — fixed 240Hz step, ChaCha20-driven per-marble velocity perturbed by Form; pure (no time/IO).
- [ ] Test: determinism — `Simulate` called twice with same input is `reflect.DeepEqual`; finish order is a permutation of 1..N; monotonic virtual time.
- [ ] Commit.

### Task 0.4: Golden tests + freeze fixtures
**Files:** Create `internal/sim/golden_test.go`, `testdata/golden/oval-v1_seed-*.json`
- [ ] Generate outcome JSON for 3 fixed seeds; write to `testdata/golden`.
- [ ] Golden test loads each fixture and asserts byte-identical `Simulate` output; `-update` flag to regenerate.
- [ ] Commit.

### Task 0.5: mr-replay CLI
**Files:** Create `cmd/mr-replay/main.go`
- [ ] Flags `--seed --track-version --marbles --forms --out`. Prints/writes outcome JSON.
- [ ] Manual check: two runs produce identical files (`diff` empty). Commit.

### Task 0.6: Makefile + CI workflow
**Files:** Create `Makefile`, `.github/workflows/ci.yml`
- [ ] `make test` = `go test ./...`; `make build`. CI runs vet + test on push.
- [ ] Commit.

---

## Phase 1 — Round lifecycle

**Exit:** rounds cycle on a clock; seed commit pre-betting, reveal at SETTLED; audit chain verifies.

### Task 1.1: Event bus
**Files:** `internal/bus/bus.go`, `internal/bus/bus_test.go`
- [ ] Typed pub/sub: `Publish(Event)`, `Subscribe(kind) <-chan Event`. Buffered, non-blocking-drop with metric. Test multi-subscriber fan-out. Commit.

### Task 1.2: Round state machine
**Files:** `internal/round/state.go`, `internal/round/state_test.go`
- [ ] States SCHEDULED→BETTING_OPEN→BETTING_CLOSED→RACING→SETTLED→ARCHIVED + VOID path. Table-test legal/illegal transitions (ROUND-1..13). Commit.

### Task 1.3: Seed commit/reveal
**Files:** `internal/round/seed.go`, `internal/round/seed_test.go`
- [ ] Generate `server_seed`, publish `commit = sha256(seed)`; reveal plaintext only on SETTLED. Test commit matches reveal; reveal blocked pre-SETTLED. Commit.

### Task 1.4: Audit hash-chain
**Files:** `internal/audit/chain.go`, `internal/audit/chain_test.go`
- [ ] Append `{seq, ts, kind, payload, prev_hash, content_hash}`; `Verify()` walks chain. Test tamper detection. Commit.

### Task 1.5: Round orchestrator + clock
**Files:** `internal/round/lifecycle.go`, `internal/round/scheduler.go`, tests
- [ ] Leader goroutine drives transitions on a configurable clock (betting 30s, cooldown 30s — compressed for demo); emits `RoundStateChanged`; calls `sim.Simulate` on BETTING_CLOSED. Test full cycle with a fake clock. Commit.

---

## Phase 2 — Markets + Odds

**Exit:** odds published per round; sum-of-implied ≈ 1+margin.

### Task 2.1: Markets catalog + resolvers (WINNER, TOP_3)
**Files:** `internal/markets/catalog.go`, `internal/markets/resolve.go`, tests
- [ ] Define market defs + `Resolve(selection, outcome) WIN|LOSS`. Test against fixed outcomes. Commit.

### Task 2.2: Monte-Carlo priors
**Files:** `internal/odds/montecarlo.go`, tests
- [ ] `Priors(track, formDist, N) map[Selection]float64` over N≥50k samples (demo). Cache per `(track_version,formDist)`. Test priors sum≈1 per market, stable across runs with fixed sampler seed. Commit.

### Task 2.3: Per-race conditioning + decimal odds
**Files:** `internal/odds/odds.go`, tests
- [ ] Condition priors on realized Forms; `odds = round2((1/p)/(1+margin))` floor 1.01. Test ODDS-4 math; sum-of-implied ≈ 1+margin. Commit.

---

## Phase 3 — Wallet + Bet gateway

**Exit:** bet debits wallet atomically; idempotent retry; slippage rejects.

### Task 3.1: Postgres store + migrations
**Files:** `internal/store/db.go`, `internal/store/migrations/0001_init.sql`
- [ ] Tables: wallets, wallet_ledger, bets, rounds, round_outcomes, audit_log. pgx pool. Test against a throwaway Postgres (docker or testcontainers); skip if no DB. Commit.

### Task 3.2: Wallet
**Files:** `internal/wallet/wallet.go`, tests
- [ ] Available/Reserved; mutations WALLET-3..6; reject negative (WALLET-8); ledger entry per mutation. Table tests. Commit.

### Task 3.3: Bet gateway (acceptance tx + idempotency + slippage)
**Files:** `internal/bet/gateway.go`, `internal/bet/reject.go`, tests
- [ ] BET-1..9: validate, slippage (ODDS-7), tx (SELECT FOR UPDATE wallet → bet_ledger → debit → ledger → audit), idempotency on `(bettor_id, client_bet_id)`. Typed rejection reasons. Tests for each rejection + idempotent retry. Commit.

---

## Phase 4 — Settlement

**Exit:** spec Gherkin scenarios (winner/combo/void) pass as acceptance tests.

### Task 4.1: Settlement engine
**Files:** `internal/settle/settle.go`, tests
- [ ] SETTLE-1..6: WIN credits stake×odds, LOSS removes reserved, VOID returns stake. Void triggers table. Commit.

### Task 4.2: Gherkin scenarios as integration tests
**Files:** `internal/settle/scenarios_test.go`
- [ ] Encode spec scenarios (happy-path winner, combo loses, void on sim failure, idempotent retry, slippage reject) end-to-end over wallet+bet+settle. Commit.

---

## Phase 5 — Real-time API + WebSocket

**Exit:** client receives full lifecycle + paced playback over WS.

### Task 5.1: WebSocket hub + channels
**Files:** `internal/api/hub.go`, `internal/api/ws.go`, tests
- [ ] Hub fans bus events to client sockets: round_state, odds, playback_frame (paced to virtual time), wallet. Test with a fake client. Commit.

### Task 5.2: REST endpoints
**Files:** `internal/api/http.go`, tests
- [ ] `POST /bet` (Idempotency-Key header), `GET /bets`, `GET /wallet`, `GET /rounds/{id}`, `GET /verify/{round}` (descriptor+seed). chi router. Handler tests. Commit.

### Task 5.3: Wire it all in marbled
**Files:** `cmd/marbled/main.go`, `internal/config/config.go`
- [ ] Compose store+bus+round+odds+bet+settle+api; serve HTTP+WS + static `web/dist`. Manual smoke: rounds cycle, WS emits, a curl bet works. Commit.

---

## Phase 6 — Frontend SPA

**Exit:** full betting loop playable in browser.

### Task 6.1: Vite + React + TS scaffold + Connection service
- [ ] `web/` Vite TS app; `Connection` (WS-first + REST fallback), typed event unions. Commit.
### Task 6.2: Zustand stores
- [ ] `roundStore`, `bettingStore`, `walletStore`. Commit.
### Task 6.3: RoundView + 2D canvas race render
- [ ] Lane render; interpolate marble positions between checkpoint/playback frames; state banner. Commit.
### Task 6.4: MarketsPanel + BetSlip (pinned odds + reconfirm)
- [ ] Tapping a selection pins odds; submit with Idempotency-Key; on ODDS_CHANGED show new odds + require reconfirm (never silent resubmit). Commit.
### Task 6.5: WalletWidget (play-money + top-up) + HistoryScreen
- [ ] Available/Reserved display, demo top-up; bet/round history. Commit.

---

## Phase 7 — Provably-fair verifier

**Exit:** in-browser verify of a settled round matches published outcome byte-for-byte.

### Task 7.1: Compile sim to WASM
**Files:** `cmd/sim-wasm/main.go`, `web/public/sim.wasm`
- [ ] `GOOS=js GOARCH=wasm` build exposing `simulate(trackVersion, seedHex, descriptorJSON)`. Commit.
### Task 7.2: Verify page
**Files:** `web/src/pages/VerifyPage.tsx`
- [ ] Load wasm, recompute hash(seed) vs commit, re-run sim, byte-compare to published outcome; show match/mismatch. Commit.

---

## Phase 8 — IN_RUNNING markets (stretch) — ✅ DONE

**Exit:** checkpoint bet settles mid-race. **Verified on prod 2026-05-21:** a
CHECKPOINT_LEADER bet on `marbles.troyanenko.com` settled (LOST) while the round
state was still `RACING`, ~4s into the 12s race, and was not re-settled at the
finish; the SSE stream carried 12 in-running RACING ticks across the race.

### Task 8.1: CHECKPOINT_LEADER market + checkpoint-time settlement — ✅
- [x] **Market + resolver** (`internal/markets/inrunning.go`): `CheckpointLeader{Index}`, `Kind()==IN_RUNNING`, resolves against `Outcome.Checkpoints[Index][0]`; enabled on the halfway checkpoint (`HalfwayCheckpointIndex=1`, CP2@0.50). `Catalog.KindOf`. Commit `dc8c92b`.
- [x] **In-running odds** (`internal/odds/inrunning.go`): `LeaderProbabilities` (position softmax, T=0.06) + `InRunningBoard`; margin `CHECKPOINT_LEADER:0.10`. Commit `dc8c92b`.
- [x] **Mid-race settlement** (`internal/settle/settle.go`): `SettleInRunning` settles only bets whose every leg is in-running, via `settleWhere` predicate; idempotent against the finish (no double-pay). Pure timeline helpers `sim.PositionsAt` / `CheckpointCrossTime` / `TimelineDuration` (`internal/sim/timeline.go`). Commit `3be9b6f`.
- [x] **Orchestrator ticker** (`internal/live/orchestrator.go`): on RACING entry, launch a ticker on a separate injectable clock (`Config.InRunningTick`/`InRunningClock`; disabled when tick==0 so the deterministic full-cycle test is untouched). Each tick maps real elapsed → virtual time, reprices the board under the mutex, publishes `EvInRunning`, and settles in-running once virtual time crosses the checkpoint. Torn down on terminal transition and ctx cancel. Commit `10ae444`.
- [x] **API + UI wiring**: `api.PumpBus` fans in `EvInRunning`, re-broadcast as a RACING state event so the existing client snapshot-refetch shows the repriced board (`internal/api/server.go`, commit `10ae444`). `MarketsPanel` labels CHECKPOINT_LEADER + WINNER_ODD_EVEN with an in-running subtitle (`web/src/...`, commit `e5a8b0c`).
- [x] Tests: `go test -race ./...` green (incl. `internal/live/inrunning_test.go` driving two independent gate clocks); `web` build + 36 vitest pass. Redeployed to Castle via `docker-compose.castle.yml`.

---

## Phase 9 — Deploy on Castle behind Cloudflare One

**Exit:** demo reachable at public hostname behind Access; WS works e2e.

### Task 9.1: Dockerize
**Files:** `deploy/Dockerfile` (multi-stage: build Go + build web, run scratch/distroless), `deploy/docker-compose.yml` (marbled + postgres)
- [x] Build + run locally; smoke test. Commit. — money path persists to Postgres, survives marbled restart.
### Task 9.2: Traefik + Castle deploy
- [x] Compose with Traefik labels (`docker.network=web`, `certresolver=cloudflare`, `priority=100`); deploy to Castle. Verify via prod URL (not localhost). — live at https://marbles.troyanenko.com; API/SPA/sim.wasm + SSE verified through the edge; full browser e2e (bet + WASM verify) passes on prod.
### Task 9.3: Cloudflare edge — Access + WAF
- [x] Inspected Castle topology: services are exposed via **Traefik directly on 80/443** with Cloudflare proxying the `*.troyanenko.com` wildcard (no `cloudflared` tunnel exists — Systems First: used the established pattern instead of introducing one). Edge TLS + CDN + managed WAF are already active via the orange-cloud proxy. Optional Access (email OTP) + rate-limit on `POST /api/bets` documented in `deploy/README.md` as account-level Zero Trust steps (not applied — gating a play-money demo is opt-in).

---

## Self-review notes

- **Spec coverage:** ROUND-1..13 → P1; RACE-1..6 → P0/P1; MARKET → P2/P8; ODDS-1..7 → P2; BET-1..9 → P3; SETTLE-1..6 → P4; WALLET-1..8 → P3; LIMIT → light in P3 (single-bet max only for demo); AUDIT-1..5 → P1 (chain) + P5 (replay endpoint); provably-fair → P0/P1/P7. Dropped per demo scope: KYC, CRG/OASIS, tax, HSM, full LIMIT set, exotic markets.
- **Demo clock:** round timings compressed (betting ~20s, race ~15s virtual, cooldown ~10s) so the demo cycles visibly. Configurable in `internal/config`.
