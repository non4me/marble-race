# SP4: Art Pass + Race Duration Implementation Plan

> **For agentic workers:** execute task-by-task with TDD where the change is logic; verify visual changes in-browser via chrome-devtools. Keep the provably-fair invariant (Finish/Checkpoints + native==wasm) intact at every step.

**Goal:** Make the 3D marble race spectacular *and* legible, last 60–120 s at natural speed (not slow-motion), and never show a blank box on clients without WebGL.

**Architecture:** Frontend renderer (three.js, `web/src/race/Race3D.tsx`) gets bloom + a side-on camera + a graceful 2D fallback. Backend gets a new, longer course `vertical@v2` (same safe builder blocks as v1) and a configurable, longer RACING window so the existing virtual→real time mapping plays the descent near 1:1.

**Tech Stack:** Go 1.26 sim, React 19 + three.js@0.184 renderer, EffectComposer/UnrealBloomPass, chrome-devtools MCP for visual verification.

---

## Status

- [x] **Bloom + tonemap** — EffectComposer + UnrealBloomPass + OutputPass, ACES filmic. Verified in-browser, deployed (commit e363cf4).
- [x] **Side-on camera** — large -X offset; reads as marbles cascading down the ramps. Deployed.
- [x] **WebGL-less 2D fallback** — webgl probe + onError + RaceErrorBoundary → 2D lane canvas. Proven by stubbing getContext→null. Deployed. Fixes "Windows shows nothing."
- [x] **In-browser visual testing loop** — chrome-devtools: poll for RACING, screenshot, read console/GPU.
- [x] **Duration: vertical@v2 longer course** — nine-tier ~190-unit course, 0.60–0.70 slope band (no stall traps). Measured 40/40 finish, band **[56, 67.5] s**, 21/40 lead changes. `courseMaxSteps` raised to `stepHz*120`.
- [x] **Configurable + longer RACING window** — `MARBLE_{BETTING,RACING,SETTLE,BETWEEN}_SEC` env overrides in scheduler; compose sets `MARBLE_RACING_SEC=60` so the ~60 s descent plays ~1:1. Frontend already maps the timeline onto `race_ms`, so no FE change.
- [x] **Monte-Carlo pricing sized for v2** — v2 is ~8× heavier/sample than v1; frame-skip only saves ~7% (physics-bound), so kept N as the lever. `MARBLE_ODDS_N=400` ≈ v1@1200's cost (~21 s on Castle). Pricing runs *before* BETTING_OPEN, not inside the window; odds are demo priors only.
- [x] **Re-lock fairness for v2** — added to `golden3DCourses()` + wasm-verify COURSES; golden regenerated; native==wasm OK for test_v1 + vertical_v1 + vertical_v2. v1 golden unchanged (raised guard didn't alter it). New `TestVerticalV2FairnessAndDrama` + structural tests.
- [x] **Further art polish**: neon-cyan wireframe edges on every track box + depth fog (background-coloured, 34→120) for the long course; capsules (rails/funnels/dividers) recast as glowing-cyan chrome **rail** material (were sharing the red bumper material → fat red sausages in the dark); bumper spheres shifted to hot orange-red so red == hazard only. Bloom over the emissive bits unchanged.
- [x] **Verify full race end-to-end in browser + deploy** — extended to vertical@v2's ~85 s descent (window `MARBLE_RACING_SEC=85`); verified live early/mid/finish via chrome-devtools screenshots across two rounds, GPU log clean (Apple M4 / ANGLE Metal), no console errors, 56/56 web tests pass, provably-fair seed reveal confirmed at SETTLED.

## Duration approach (decided)

The virtual descent is ~20 s; the frontend compresses it into the 12 s RACING
window → the ~10 s race we see. Stretching the *window* to 75 s would play that
20 s timeline as 3.75× slow-motion (floaty, wrong). The correct fix is a
genuinely longer course so the descent *naturally* takes ~75 s, then play it
near 1:1.

Levers (per-course, leaving global physics constants and v1 untouched):
- segment count + length (more tiers),
- slope steepness (gentler = slower = more time),
- per-course gravity magnitude.

`courseMaxSteps` guard must rise from `stepHz*30` to ~`stepHz*120`. v1 finishes
~20 s via `allFinished`, so the loop exits before the old guard — raising it
does **not** change v1's outcome (re-verified by golden + wasm-verify).
`courseSampleEvery` is cosmetic (Finish/Checkpoints computed every step), so it
may be tuned for payload without breaking golden.

## Re-lock checklist for vertical@v2
1. `courseBuilders["vertical@v2"] = verticalV2` in course_vertical*.go
2. Add v2 to `golden3DCourses()` (simulate3d_golden_test.go)
3. Add v2 desc to `scripts/verify-wasm-determinism.sh` COURSES + desc JSON
4. `go test ./internal/sim -run Golden3D -update` then `make wasm-verify`
5. New invariant test (analogue of TestVerticalV1FairnessAndDrama) with the
   longer duration band; assert ≥90% finish before the guard + lead changes
6. Flip `MARBLE_VERSION: "v2"` in deploy compose; keep v1 registered as fallback
