# SP8 #3 — Minimum roll speed (vertical@v5) Implementation Plan

**Goal:** Cure the end-of-race crawl (Vlad msg 987 #3) by enforcing a minimum
down-course speed proportional to the local descent angle, on a NEW track version
(v5) so archived v4 rounds stay reproducible.

**Telegram (Vlad, chat_id 386182455, msg 987 #3):** *"Нужно ввести минимальную
скорость, которая должна соответствовать примерной скорости скатывания шара по
гладкой поверхности под актуальным углом спуска. Сейчас часто шары катаются очень
медленно в конце забега. Это раздражает."*

## Root cause (Phase 1, MEASURED)
- Damping model is LINEAR (friction removes a fixed fraction of tangential speed
  per contact) → terminal speed ∝ sinθ. So the right floor is LINEAR in sinθ.
- `TangentAt` returns a UNIT vector ⇒ `-tan.Y` = sin(local descent angle) exactly,
  computable with only `+ - * /` (native==wasm safe; no trig, no FMA).
- Finish basin `pFinSlope=0.5` ⇒ sinθ=0.447; measured along-speed there drops to
  ~2.8–4.1 m/s avg, min ~1.0, with 1–8% of samples crawling <1.5 m/s (worst in the
  pre-line funnel pileup). That crawl is what Vlad sees.

## Design
- `vMin = MinRollSpeed · max(0, -tan.Y)`; each step, after the force application,
  top the along-tangent velocity component up to vMin if below it (add only along
  tan — lateral/normal motion, hence the marble's line, is untouched).
- Per-course opt-in via `Course.MinRollSpeed` (zero = legacy, byte-identical
  goldens). Engine path shared, gated `>0`.
- CONSTRAINT: hard ≥60s floor over 120 seeds (`TestVerticalV4MinDuration`,
  user demand "не менее одной минуты"); baseline v4 min=62.3s. A speed floor
  shortens races, so v5 = floor + node-count bump to restore ≥60s with margin.
  → (C, nodes) locked by the 120-seed sweep (TestZZDurationSweep).

## Tasks

### Task A: mechanism (constant-independent) — DONE
- [x] `internal/sim/course.go`: add `Course.MinRollSpeed float64` (documented).
- [x] `internal/sim/simulate3d.go`: floor injection in the force loop, gated `>0`.

### Task B: pick (C, nodes) — IN PROGRESS (sweep running, bg bef3mu8us)
- [ ] Read TestZZDurationSweep output: pick the (C, nodes) with min≥~63s (margin
      over 60), max≤~110s (under 115 guard / sizes RACING_SEC), basin-crawl≈0,
      and a natural floor (target C≈6–8). Record the table in the spec.

### Task C: register vertical@v5
- [ ] Create `internal/sim/course_procedural_v5.go`: `init()` registers
      `vertical@v5` = `verticalV4n(n, pV5Nodes, rng)` then sets `c.MinRollSpeed = pV5MinRoll`
      (Radius already set by verticalV4n). Document the knobs.
- [ ] Mirror v4 tests for v5: MinDuration (∈[60,115] over 120), FairnessAndDrama
      (completed/leadChanges/distinctWinners), Contained (escape guard), Determinism.

### Task D: lock provably-fair artifacts
- [ ] Add `vertical_v5` entry to `golden3DCourses()` (simulate3d_golden_test.go).
- [ ] Add `vertical_v5` desc + COURSES entry to `scripts/verify-wasm-determinism.sh`.
- [ ] `make golden` (regenerate testdata/golden3d/vertical_v5.json).
- [ ] `make fma-check && make wasm-verify` — assert native==wasm bit-for-bit.
- [ ] `make test` — full suite green (legacy goldens unchanged).

### Task E: deploy
- [ ] DELETE `internal/sim/zz_crawl_probe_test.go` (throwaway).
- [ ] `deploy/docker-compose.castle.yml`: `MARBLE_VERSION: v4 → v5`; re-size
      `MARBLE_RACING_SEC` from the v5 duration band (top of band).
- [ ] Build + deploy to Castle (ssh vps), restart `marbled`.
- [ ] Browser-verify on https://marbles.troyanenko.com: reload during RACING,
      screenshot the finish — confirm balls roll briskly to the line, no crawl.

### Task F: record + report
- [ ] Append the SP8 #3 section to the spec (root cause, sweep table, chosen
      (C,nodes), v5 duration band, RACING_SEC).
- [ ] Reply to Vlad on Telegram (chat_id 386182455): crawl fix + the #1-bias
      answer (msg 993, from TestZZWinnerBias).

## Bias question (Vlad msg 993) — measured alongside
- [ ] TestZZWinnerBias (400 seeds, equal forms): report wins% per id; expected
      ~12.5% each. RNG draws are sequential/independent and spawn slots are
      randomized, so no structural #1 edge is expected — confirm empirically.
