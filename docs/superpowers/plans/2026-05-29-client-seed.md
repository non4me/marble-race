# Item 4 — CLIENT_SEED contribution (provably-fair core) — PLAN

Vlad msg 2004, green-lit. Last remaining green-lit feature. FAIRNESS CORE → delicate, well-tested,
backward-compatible. Spec flags the *source model* as `@needs-product` (docs/marble-race-betting.spec.md:365).

## Current model (from the seed-lifecycle recon, 2026-05-29)
- `domain.Seed{ServerSeed []byte}`; `Seed.Commit() = sha256(ServerSeed)` (`internal/domain/seed.go:44`).
- RNG = ChaCha20 keyed by `sha256(ServerSeed)`, zero nonce (`internal/sim/rng.go:30`). ALL race randomness
  (course assembly, spawn-perm, jitter, momentum) flows from this one key.
- `forms[i]=rand.IntN(5)-2` uses the **global** PRNG, not the seed — but forms are published in the
  descriptor and the verifier re-sims from the published descriptor, so that's fine and untouched.
- Commit published at BETTING_OPEN (`snapshot.Commit`); seed revealed at SETTLED (`snapshot.Seed`,
  gated by `SealedSeed.Reveal` → StateSettled/Archived).
- Verifier: `verify.ts` hashes revealed seed → checks `== commit`; WASM `marbleSimulate(seedHex, descJSON)`
  → `SimulateAny(desc, seed)` → compares Finish/Checkpoints. Goldens lock seed→outcome (FMA-guarded,
  linux/amd64). Settlement reads ONLY Outcome.Finish + Outcome.Checkpoints (timeline cosmetic).

## Core derivation change (model-independent, backward-compatible)
Keep **commit = sha256(server_seed)** (server commits BEFORE any client entropy → cannot grind).
Make the **RNG key = sha256(server_seed ‖ client_seed)** via streaming hash:
```go
h := sha256.New(); h.Write(ServerSeed); h.Write(ClientSeed); key := h.Sum(nil)
```
- `ClientSeed` empty/nil ⇒ key == sha256(ServerSeed) == today ⇒ **existing goldens stay green**, only
  new non-empty cases need new fixtures. Verified-by-construction (h.Write of empty is a no-op).
- Only `rng.go:30` changes its key input; `Seed.Commit()` stays `sha256(ServerSeed)`.
- `domain.Seed` gains `ClientSeed []byte` (defaults empty). `SeedFromHex`/hex round-trip extended.

## THE OPEN PRODUCT FORK — where does client_seed come from in a SHARED race?
This is one race for all spectators, so "each player picks their own seed" doesn't map. Options:

- **A. Player entropy during BETTING_OPEN (recommended — true "contribution").** Clients POST a short
  entropy string while betting is open; round `client_seed = sha256(concat(contributions in arrival order))`
  (empty if none). Commit (server_seed) is published *before* contributions, so neither side can grind.
  Reveal: server_seed + client_seed + the contribution list. Most compelling demo of provable fairness;
  most work (new POST endpoint + orchestrator accumulation + concurrency + UI input).
- **B. Round-seed chain (simplest, robust).** `client_seed = previous round's revealed server_seed`
  (public, unpredictable before that round settled). No new endpoint/UI. "Client" here = prior round,
  not a human — weaker on the "player contributes" intent but still a real external-to-this-round input.
- **D. External public beacon** (future block hash / drand). Most rigorous, needs extra infra — overkill
  for a play-money demo.

Recommendation: **A** (it's literally "client_seed *contribution*"), with graceful empty→current behavior.
→ Confirm with Vlad before building the source mechanism. The derivation/verifier/spec work below is
shared by all models.

## Touch points (shared work, all models)
1. `internal/domain/seed.go` — add `ClientSeed []byte`; keep `Commit()=sha256(ServerSeed)`; hex helpers.
2. `internal/sim/rng.go:30` — key = streaming sha256(ServerSeed‖ClientSeed).
3. `internal/round/seed.go` / `lifecycle.go` — thread client_seed into the round; reveal it at SETTLED
   alongside server_seed (new `StateChange.ClientSeed`).
4. `internal/live/snapshot.go` + `orchestrator.go` — `Snapshot.ClientSeed` (revealed at SETTLED, omitempty);
   `RoundRecord.ClientSeed` persisted in the round log.
5. `cmd/sim-wasm/main.go` — `marbleSimulate(serverSeedHex, clientSeedHex, descJSON)` (extra arg; empty ok).
6. `web/src/verify/{verify.ts,wasm.ts}` + `web/src/pages/VerifyPage.tsx` + `web/src/api/types.ts` —
   carry client_seed; verify `commit==sha256(server_seed)` AND re-sim with both seeds; show client_seed.
7. `docs/marble-race-betting.spec.md` — document the chosen model (lines ~23, RACE-5, scenario ~276, line 365).
8. Model-A only: `internal/live` POST-contribution endpoint + accumulation during BETTING_OPEN + UI field.

## Tests / determinism
- New unit test: empty client_seed ⇒ identical key/outcome as server-only (lock backward-compat).
- New unit test: non-empty client_seed ⇒ different, reproducible outcome; verifier round-trips.
- Goldens: existing (empty client_seed) must NOT change — run `make test` / golden compare to confirm
  bit-identity first. Add a small non-empty-client_seed golden if useful. `make wasm-verify` native==wasm.
- WASM signature change ⇒ rebuild sim.wasm; verify VerifyPage end-to-end in browser.

## Sequencing
1. Confirm source model (A/B) with Vlad. — ASKED (TG 2043), awaiting.
2. ✅ DONE Land the additive derivation + Seed field + backward-compat test (no behavior change for empty).
   `domain.Seed.ClientSeed` + `Seed.RNGKey()=sha256(server‖client)` (commit stays server-only);
   `rng.go` uses `RNGKey()`. Tests: `internal/domain/seed_test.go` (RNGKey backward-compat + mix) +
   `internal/sim/rng_test.go::TestRNGClientSeedBackwardCompat`. **Golden tests PASS (`go test NOFMA`,
   24.7s) → empty client_seed is bit-identical across all 14 versions × 3 seeds.** build/vet/gofmt clean.
   NOT deployed (no-op until a source is wired; will batch with the rest).
3. Reveal/snapshot/record plumbing (StateChange.ClientSeed, Snapshot.ClientSeed omitempty, RoundRecord.ClientSeed) — shared by A/B.
4. WASM+verifier+UI: `marbleSimulate(serverSeedHex, clientSeedHex, descJSON)` + verify.ts/wasm.ts/VerifyPage/types.ts — shared by A/B.
5. Source mechanism — A (endpoint+accumulation+UI) or B (prior-round seed chain). BLOCKED on step 1.
6. Spec + goldens + wasm-verify + browser verify.  7. Deploy, verify live.
