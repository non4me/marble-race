# Marble Race Betting

**A deterministic, provably-fair 3D marble-race betting game — proof of concept.**

A reference implementation of EU mutual-betting ("zakłady wzajemne") markets on
server-simulated 3D marble races. The server commits to a secret seed, runs a **pure
deterministic physics simulation** to decide the race, plays it back in the browser as a
Three.js animation paced to virtual race time, settles bets, then **reveals the seed** so
anyone can independently re-run the exact race — in their own browser, via WebAssembly —
and confirm the result byte-for-byte.

> **▶ Live demo: https://marbles.troyanenko.com/**
> A continuous cycle of races with live betting markets and Monte-Carlo odds. Open the
> "verify" view to re-simulate a finished round from its revealed seed, in-browser.

![A race in progress on a procedural vertical course](docs/img/race.png)

---

## Why it's interesting

The hard part of a provably-fair betting product is making a result that is **computed once,
on the server, and independently verifiable by anyone — bit-for-bit, on different hardware.**
Floating-point physics fights you here, and this repo's answer to that is the most
interesting thing in it.

- **One simulator, compiled three ways.** The exact same Go physics code runs as (a) the
  server, (b) a `mr-replay` CLI, and (c) a `js/wasm` build the browser runs to verify.
  Identical code, identical math.
- **Cross-platform bit-exactness via disabled FMA.** Native arm64/amd64 fuse `a*b+c` into a
  single rounding; WebAssembly has no FMA and rounds twice — a ~1-ULP divergence, which is
  enough to flip the finish order on the vertical course. The build **disables FMA**
  (`-gcflags=all=-d=fmahash=…`) so native == WASM bit-for-bit, and the test suite *refuses
  to run* if a build slipped FMA in.
- **The result is sealed until settlement.** The plaintext server seed is only retrievable
  once the round reaches `SETTLED`/`ARCHIVED`; before that, only its hash is public.

## How a round works

The orchestrator runs a perpetual state machine (`internal/round`, `internal/live`):

```
SCHEDULED ──► BETTING_OPEN ──► BETTING_CLOSED ──► RACING ──► SETTLED ──► ARCHIVED ──► next
  │             (~30s,            (race            (~100s,     (pre-race    (seed stays
  │              markets +         simulated        outcome     bets         revealed,
 commit          live odds)        deterministically) revealed   settle,      audit-logged)
 SHA-256                            from the seed)    progressively; seed
 of server_seed                                       in-running    REVEALED)
                                                      markets settle
                                                      mid-race
```

1. **Commit.** At `SCHEDULED` the server draws a 32-byte secret `server_seed` and publishes
   `SHA-256(server_seed)`. It cannot change the seed afterwards.
2. **Bet.** During `BETTING_OPEN` markets accept stakes; odds are Monte-Carlo priors.
3. **Simulate.** At `BETTING_CLOSED` the race is simulated deterministically from the seed,
   producing the authoritative outcome timeline.
4. **Race + settle.** The browser plays the race back; in-running checkpoint markets settle
   as the field passes them. At `SETTLED` pre-race bets settle and the **seed is revealed**.
5. **Verify.** Anyone re-runs the race from the revealed seed (CLI or in-browser WASM) and
   asserts it reproduces byte-for-byte.

**Markets:** WINNER, TOP_3, FORECAST, TRICAST, HEAD_TO_HEAD, ODD_EVEN, and in-running
CHECKPOINT_LEADER_k.

![Live betting markets with Monte-Carlo odds](docs/img/betting.png)

## Key design decisions

- **Determinism is the contract.** Physics is `float64` with a **fixed RNG draw order** (per
  step, per marble ascending); any change to draw order or geometry bumps a `track_version`.
  FMA is disabled at build time so native and WASM agree to the bit; `make fma-check` asserts
  the simulator emits zero FMA opcodes, `make wasm-verify` diffs the WASM build against native
  goldens, and the sim package's `TestMain` aborts the suite if the build is FMA-active.
  Goldens are regenerated on linux/amd64 because even FMA-disabled macOS arm64 drifts ~1 ULP
  from production Linux.
- **Provably-fair commit/reveal.** The commitment is `SHA-256(server_seed)` **only** — it
  deliberately excludes the client seed, so the server fixes its seed before any client
  entropy exists and can't grind it. The RNG key is `SHA-256(server_seed ‖ client_seed)`; an
  empty client seed reduces cleanly to `SHA-256(server_seed)`, keeping historical rounds
  reproducible. A sealed-seed wrapper only returns plaintext once the round is settled.
- **A "drama filter" that doesn't compromise fairness.** Candidate seeds that would produce
  too few lead changes are rejected (a target derived *deterministically from the seed
  itself*, bounded retries). The committed seed remains the sole source of truth, so this
  tunes excitement without touching verifiability.
- **ChaCha20 CSPRNG.** Keyed by the RNG key, fixed nonce, keystream consumed strictly
  sequentially; `Float64()` reads 8 big-endian bytes → `u >> 11 / 2^53`.
- **Append-only audit + replay.** The orchestrator writes an append-only JSONL round log;
  `mr-replay` can reload a round by commitment hash and re-assert the recomputed finish,
  exiting non-zero on `REPRO MISMATCH`.
- **Odds are cosmetic; settlement is provably-fair.** Odds are Monte-Carlo priors with a
  small margin (WINNER 8%, TOP_3 10%, …), floored and capped — but the outcome is fixed by
  the seed, independently of pricing.

## Architecture

A **Go 1.26 modular monolith** with a React/Three.js front end.

- **Backend (Go)** — only two external deps (`pgx` for Postgres, `x/crypto` for ChaCha20).
  - `cmd/marbled` — the server: round orchestrator + REST/SSE API + serves the SPA.
  - `cmd/mr-replay` — replay/verify CLI (by seed, or by commitment against the round log).
  - `cmd/sim-wasm` — the `js/wasm` build the browser runs to verify.
  - `internal/` — `domain` (the seed/commit/RNG-key core), `sim` (the deterministic 3D
    simulator + 14 versioned procedural courses), `round` (lifecycle state machine + sealed
    seed), `live` (orchestrator + round-log), `markets`, `odds`, `bet`, `settle`, `wallet`,
    `audit` (hash-chained), `store` (memory / Postgres), `api` (HTTP + SSE).
- **Frontend (`web/`)** — React 19 + TypeScript + Vite + Zustand; **Three.js** renderer
  (`src/race/`) that plays the race reconciled against the server's authoritative timeline,
  plus an in-browser verifier (`src/verify/`) running the WASM sim.
- **Storage is pluggable** — in-memory by default; Postgres when `DATABASE_URL` is set.
  There is no auth in the app; access gating is external (Cloudflare / Traefik).

## Build / run / test

```bash
# Local stack (Go server + Postgres), served at http://localhost:8080
docker compose -f deploy/docker-compose.yml up --build

# The Go binary also runs standalone with in-memory storage (no DATABASE_URL).

# Tests — ALWAYS via make (the sim's TestMain refuses to run under an FMA-active build):
make test          # NOFMA, long Monte-Carlo property sweeps
make race          # + race detector
make wasm-verify   # WASM build diffed against native goldens
make fma-check     # assert the simulator emits zero FMA opcodes
make golden        # regenerate goldens (forced to linux/amd64 via Docker)
make replay SEED=… # or COMMIT=… against a round log

# Frontend
cd web && npm install && npm run dev   # build: tsc --noEmit && vite build
```

> ⚠️ Never `go test ./internal/sim/...` directly — its `TestMain` aborts unless the build is
> FMA-disabled. Use the `make` targets, which set the right build flags.

## Status

Proof of concept. The deterministic simulator, provably-fair commit/reveal, three-way
build (server / CLI / WASM verifier), betting markets and settlement, 3D renderer, and the
deploy path are implemented and deployed. External items (legal opinions, lab certification,
pen-test) are out of scope for a POC. The `marble:marble` Postgres credential in the compose
files is a throwaway local-development default for an internal-only database.
