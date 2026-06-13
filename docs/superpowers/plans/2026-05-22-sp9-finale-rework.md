# SP9 Finale Rework — Implementation Plan

> Spec: `docs/superpowers/specs/2026-05-21-sp6-procedural-dynamic-track-design.md` (SP9 section).
> Goal: readable single-file finish lineup + correct finish-camera framing (client-only), and trailer catch-up after top-3 (sim → vertical@v6, re-locked).

**Order:** D-A first (client-only, no fairness re-lock, addresses the headline screenshot), then D-B (sim v6 + re-lock). One change at a time; verify in browser on prod after each deploy.

---

## D-A — Finale chute lineup + camera (web only, ZERO fairness impact)

### A3-core. `finaleLineup.ts` — pure slot/path math (TDD first)
- Create `web/src/race/finaleLineup.ts` + `finaleLineup.test.ts`.
- `chuteSlots(centerlineEnd, downDir, count, radius, gap)` → array of world `[x,y,z]` slot centers, single-file down-course, spaced by ~2·radius+gap, slot 0 nearest the aperture (= winner).
- `lineupPositions(finishOrder, slots)` → map marbleId → slot world pos (slot index = index in finishOrder).
- Tests: N slots colinear along downDir; spacing == 2r+gap; winner (finishOrder[0]) → slot 0; ids not in finishOrder fall back to trailing slots by id.
- [ ] write tests → run (fail) → implement → run (pass).

### A2. Chute scenery in Race3D
- In `buildCourseGroup` (or a `buildFinaleGroup` helper), at `course.centerline[last]`, add Three.js meshes: converging funnel rails to a ~1.6-wide aperture + a single-file trough (two rails 1 ball-width apart) extending down-course, sloped. Render-only; not in descriptor.
- Reuse rail/material styles already in Race3D. Ensure added under the scene root so `disposeObject3D` frees it.
- [ ] implement; visually confirm via screenshot.

### A3-apply. Lineup choreography in the marble update loop
- Where finished marbles are currently frozen+separated (`points3DFrameAt` + marbleSeparation), instead drive each finished marble toward its `lineupPositions` slot with an ease (lerp toward slot; once all finished, all rest in single file).
- Keep still-racing marbles on the authoritative timeline path unchanged.
- Drive ordering from `snapshot.outcome.finish` (thread the prop into Race3D like Standings gets `finishOrder`).
- [ ] implement; confirm lineup order matches Standings + Outcome.Finish.

### A1. Finish camera framing
- In `cameraRig.ts`: raise `FINISH_BOOM`/`FINISH_LIFT`, bias look toward chute mid-point so chute + all balls stay in frame.
- Add `cameraRig.test.ts` finish case asserting chute extent stays within frustum/look bounds.
- [ ] write test → implement → pass.

### A-ship
- [ ] `npm run -C web test` green; `tsc` clean.
- [ ] Deploy (rsync from PROJECT ROOT — cd inside the command; never mask exit with tail) → build → prod /api/health 200.
- [ ] Browser-verify on prod: finale shows one-at-a-time funnel + single-file lineup in finish order; camera keeps chute+balls in play area; heap still bounded.

## D-B — Trailer catch-up after top-3 (sim → vertical@v6, re-lock)

### B1. CatchupGain field + per-step floor boost (TDD) — DONE
- Add `Course.CatchupGain float64` (zero = off). In `simulate3d.go` per-step loop: count latched `done[]`; once `>=3`, for still-racing marbles use `effMinRoll = MinRollSpeed*(1+CatchupGain)` in the `vMin` top-up. Only `+ - * /`.
- Unit test (Go): a course with CatchupGain>0 yields higher tail speed / shorter tail time than CatchupGain=0 on a fixed seed; legacy (gain=0) outcome byte-identical to before.
- [x] write test → implement → pass. `internal/sim/catchup_test.go` (TestCatchupCompressesTail: podium identical + tail shorter; TestCatchupGainZeroIsInert). Field on `Course` (course.go); count is integer-only `finished` at top of step loop; boost gated `CatchupGain>0 && finished>=3` so the gain=0 path is the literal old line `vMin = MinRollSpeed*s` → goldens intact. Refactored `SimulateCourse` → thin shell + `simulateCourseRun(desc, course, rng)` seam so a test can inject a hand-built course.
- [x] **fma-check clean** — new code emits 0 FMA (native==wasm op-set preserved).

> **Two test-running learnings (cost a false-alarm "golden FAIL"):** the sim suite MUST be run with the Makefile's `NOFMA` gcflags (`-gcflags=all=-d=fmahash=1111…`) — a plain `go test` emits FMA and *flips v4/v5 finish orders ~1 ULP*, so vertical_v4/v5 goldens "fail" spuriously (v1/v2/v3 are robust and mask it). Also use `-timeout 30m` (not the 600s default) — the multi-hundred-seed sweeps exceed it. Easiest: `make test` / `make wasm-verify` apply both.

### B2. Register vertical@v6 + re-lock
- `course_procedural_v6.go`: `verticalV6 = verticalV5 layout + CatchupGain=pV6CatchupGain`. Register `"vertical@v6"`. Keep v5 untouched.
- Add to golden courses; generate `testdata/golden3d/vertical_v6.json`; wire into wasm verifier descriptor table.
- [ ] `go test ./internal/sim/...` (golden regen) ; `make wasm-verify` native==wasm.
- [ ] 120-seed duration sweep: every seed ≥60 s and <115 s; tune `pV6CatchupGain` if tail floor regresses min duration.

### B-ship
- [ ] Flip prod `MARBLE_VERSION=v6` in deploy compose; deploy; /api/state shows track_version v6.
- [ ] Browser-verify: trailers visibly hurry after 3 finish; race still ≥60 s.

## Wrap
- [ ] Update spec SP9 with final constants + sweep numbers + verification evidence.
- [ ] Update `marble_race` memory (v6, finale lineup).
- [ ] Telegram report to Vlad (chat_id 386182455).
