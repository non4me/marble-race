# Leader Crown, Finale Dissipation & vertical@v15 Realism (2026-05-31)

Closes the final batch of Marble Race work for this version (Vlad msgs
2336/2340/2341/2342/2346/2347, wrapped by 2354 "document everything and push —
work on this version is finished"). Three display-only features plus one
fairness-affecting sim version bump.

## 1. Floating leader crown (msgs 2336/2340/2341) — display-only

A glowing gold crown floats and bobs above the current race leader, styled like
the castle-door chess emblems (king ♚ / queen ♛) in the start-countdown
Royal-Gold palette.

- **`Race3D.tsx::leaderCrownTex(king)`** — bakes the crown texture: soft radial
  halo + a tight glow pass + metallic vertical-sheen gradient fill + bright
  contour stroke, on a transparent canvas. The king glyph's font finial renders
  as an "X" tofu box, so it's erased and replaced with a clean Greek "+" cross
  (the same trick as `startCastle.ts::emblemTex`, with the halo restored in the
  cleared band so there's no transparent hole).
- **`Race3D.tsx::buildLeaderCrown()`** — a billboarded `THREE.Group`: crown plane
  + arcane ring (`countdownRingTex(CD_GOLD)`) + 9 sparkle motes on a golden-angle
  spiral. All HUD-style (`depthTest:false`, renderOrder 29/30) so the marker is
  never hidden behind track geometry. `update()` floats it above the leader with
  an internal position lerp (a lead change *glides* the crown across) + bob +
  billboard; `dissipate(p,…)` plays the finale burst (see §3). Both crown
  textures are freed in cleanup via `leaderCrown.dispose()` — the scene-traversal
  cleanup only frees the *mapped* texture, so the unused king/queen one would
  otherwise leak one 512² canvas per round.
- **King vs queen** is chosen **per round, deterministically from `roundId`**
  (`hash & 1`: even → queen, odd → king). Display-only, so a seed-derived pick
  has no fairness weight, but it stays reproducible/verifiable and never uses
  `Math.random`.
- **Size** = `marbleRadius * 1.42` (half the preview proportion Vlad approved in
  msg 2340 — the preview crown plane was 2.83× the ball radius).
- **Leader** = max `continuousProgress` during RACING (the same notion the chase
  camera uses, so the crown sits on the marble the camera follows) / `leaderId`
  during the finale (rides the winner down to the podium). Hidden in pre-race.
- Debug hook `window.__r3d_crown = {idx, king, visible, dissP}`.

## 2. Crown glow reduced (msg 2346 «размывает контуры») — display-only

The baked glow was washing out the crown's outline. In `leaderCrownTex`:
`shadowBlur` 30 → 12, halo center alpha 0.34 → 0.16 / mid 0.10 → 0.05,
king-cross blur 20 → 10, and the contour stroke 5 → 6 (the stroke *defines* the
edge, so it's kept crisp and a touch heavier now the diffuse glow is dialled
down).

## 3. Finale dissipation (msg 2342) — display-only + one additive backend field

In the final `FINALE_BURST_DUR = 2.5` s before a finished round's podium scene is
replaced, the marbles **and** the leader crown dissolve in a burst like the end
of the start countdown.

- **Backend (`internal/live/snapshot.go`): new `Snapshot.RoundEndsInMs`
  (`round_ends_in_ms`)** — authoritative ms until the podium display ends and the
  next round replaces the scene, symmetric with `RaceStartsInMs`. The podium
  shows across SETTLED then ARCHIVED (`SettleCooldown` then `BetweenRounds` run
  back to back), so from SETTLED it's `SettleCooldown + BetweenRounds − elapsed`,
  from ARCHIVED it's `BetweenRounds − elapsed`, 0 otherwise. Derived from phase
  entry time + configured durations — **never feeds the sim/fairness path**.
- **Client (`Race3D.tsx`):** the `roundEndsInMs` prop anchors an absolute
  `roundEndTargetRef` (>700 ms drift guard; reset to 0 off-finale). Each frame in
  SETTLED/ARCHIVED, `dissP` ramps 0→1 over the final `FINALE_BURST_DUR`.
  `leaderCrown.dissipate(p,…)` flares + fades the crown, expands the ring, and
  flings the motes outward; `dissipateMarble(mesh, p)` fades each marble's
  material (opacity `(1−p)²`), swells it slightly (×1.3), brightens its emissive
  for a glow-out, and fades the number-badge child.
- **Debug scrub `window.__r3d_forceDissP` (0..1)** freezes the burst at a fixed
  value for clean capture/preview (like `__r3d_finaleElevDeg`). The dissolve
  render is entirely client-side, so setting it in one browser never affects
  other viewers.
- No lag: measured 60.2 fps during RACING with the crown active.

## 4. vertical@v15 — realistic racing (msgs 2329/2330/2331/2347) — FAIRNESS BUMP

**Root cause of the runaway** («лидер уходит в отрыв… убирает интригу»): the sim
had **no global drag** — only on-contact friction — so on a descent a
lucky-momentum marble accelerated without bound and ran away by mid-track.

**Fix — gated per-course terminal-velocity drag:**
- `Course.Drag` + `World.Drag`; applied in `World.integrate` as
  `Vel = (Vel + g·h) · (1 − Drag·h)` — only `+ − * /`, so native stays
  bit-identical to the wasm verifier. `Drag == 0` takes the original
  gravity-only branch, so **every legacy course (v1–v14/test) is byte-identical**
  (verified: `make golden` re-update touched no v1–v14 golden, only added
  `vertical_v15.json`).
- A terminal velocity `v_term ≈ g·sinθ / Drag` caps top speed; the raised
  `MinRollSpeed` floor holds the slow marbles up. Cap + floor squeeze the speed
  band → a dense pack like real marble races, and the lead changes when the
  leader hits the connector obstacle and the nearest rival passes (msg 2331),
  not from a breakaway.

**`course_procedural_v15.go`** = v14's exact layout (same RNG draw schedule →
same geometry) with `pV15Drag = 1.0` and `pV15MinRoll = 16` (was `pV7MinRoll =
10`); `RecoveryTimeS`, `CatchupGain`, and the connector are inherited.

**Tuning** (`internal/sim/v15tune_test.go`, env-gated `MARBLE_TUNE=1`, 60 seeds,
NOFMA). Metrics = leader-breakaway (max (1st−2nd)/track), mid-race pack spread,
lead changes, virtual duration:

| drag | floor | leader breakaway | pack spread @mid | lead changes | duration |
|------|-------|------------------|------------------|--------------|----------|
| 0.0 (v14) | 10 | **0.223** | 0.267 | 5.4 | 65.5 s |
| 0.7 | 10 | 0.034 | 0.106 | 5.5 | 90.8 s |
| 1.0 | 10 | 0.026 | 0.105 | 5.0 | 93.4 s |
| **1.0** | **16** | **0.035** | **0.094** | **5.1** | **64.6 s** |

Chosen **drag = 1.0 / floor = 16**: leader breakaway **22% → 3.5%** of track,
mid-race pack spread **27% → 9%**, lead changes preserved (~5/race), virtual race
length unchanged (~65 s — the raised floor offsets the drag so the race doesn't
drag on). Matches Vlad's "reduce max ~2×, raise min" exactly.

**Fairness pipeline:** `vertical_v15` added to `golden3DCourses()` (forms
`[1,-1,2,0,-2,1,0,-1]`) and `scripts/verify-wasm-determinism.sh`; golden
regenerated on linux/amd64; `make wasm-verify` confirms native == wasm
bit-for-bit. Prod switched `MARBLE_VERSION "v14" → "v15"` in
`deploy/docker-compose.castle.yml`.

## Verification & deploy

- Web: 229 vitest pass, `tsc` clean. Go: builds, `go vet` clean, goldens
  byte-identical for v1–v14, native==wasm for all courses incl. v15.
- Deployed to Castle via `docker compose -f deploy/docker-compose.castle.yml up
  -d --build`. Crown (king/queen alternation), glow, and dissipation verified
  live; v15 dense pack verified live.
