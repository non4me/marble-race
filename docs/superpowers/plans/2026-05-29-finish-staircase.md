# Finish Staircase — integrate the approved switchback staircase as the track-end скат

> **STATUS 2026-05-29 (Vlad msg 2082 = "(1)" smooth roll → built + deployed + live-verified):**
> Implemented exactly per plan. `finaleLineup.ts`: `staircaseLayout/staircasePath/staircaseSlots/stairWorld`
> + `StaircaseDims/StairStep` (+7 unit tests, 36/36 pass). `Race3D.tsx`: `buildFinishStaircase()` +
> `makeStairEnv()`, swapped `troughPath`→`staircasePath`, **removed the now-dead podium-collision physics**
> (finalePodium/podiumStates/podiumStep/slotSideX/PODIUM_V0 + the `three/podiumPhysics` import) — marbles ease
> straight along the path to their lawn slot; camera leader-emergence now keys off path-progress (≥80%). Metallic
> frame via **per-material envMap** (RoomEnvironment, freed in cleanup) — NOT scene.environment (regression-checked:
> BO scene pixel-unchanged; only 37 staircase meshes carry an envMap). Deployed (health 200); live finale verified:
> marbles descend по очереди налево→направо and line up winner-first on the lawn. tsc + web build clean.
> **OPEN (Vlad TG 2084/2085):** (1) finale CAMERA still old-trough angle (high; a park conifer clips it) → tune
> cameraRig to frame the staircase side-on; (2) steps read small vs the r≈0.8 marbles → consider larger step run.
> No sim/golden/backend change (pure web).
>
> **STAIR TUNE (Vlad msg 2086):** nUp/nLo 7→4, gUp/gLo reduced (r*1.25 / r*1.4) ⇒ steeper, compact foot at the red
> line. Deployed + verified (winner marble_4, 8 lined up). **CAMERA EXPERIMENT (Vlad msg 2090):** replaced the
> behind-chase + finale turnaround with `computeLeadAheadRig` (camera leads IN FRONT of the leader, looks back,
> start→finish, no rotation) on both LEAD_TRACK + FINALE_PODIUM; old computeRig/troughFraming kept exported for
> revert. +1 cameraRig test (62/62). Deployed + verified (mid-race field barrels toward the lens; finale looks
> back at the staircase + finishing-order lineup). Awaiting Vlad's call on distance/height/lead/angle tuning.
>
> **CAMERA REFINE (Vlad msg 2094 — «камера достаточно далеко, лидер виден всегда в независимости от скорости;
> после финиша лидера камера останавливается в финальной позиции и больше не двигается; финальная позиция та
> что была и перед этим»):** two changes. (1) Leader-always-visible: `LEAD_AHEAD` 13→20, `LEAD_HEIGHT` 5.5→8
> (cameraRig.ts) + `STEADY_LERP.LEAD_TRACK` 0.05→0.11 (cameraStateMachine.ts). Root cause of speed-dependence:
> the lead-ahead target rides AHEAD of the leader, so a slow lerp let the eased camera lag ~(1/lerp−1)× the
> per-frame leader speed → a fast leader closed on / overshot the lens. Snappier track + bigger lead keep the
> camera the intended distance ahead at peak descent speed; the rig already LOOKS at the leader so it stays
> centred regardless of residual lag. (2) Freeze-at-finish: FINALE_PODIUM now LATCHES the lead-ahead pose into
> `finaleFrozenPos/Look` (Race3D, effect-scoped → reset per round) the frame `leaderEmerged` first holds (leader
> ≥80% down its staircase path = essentially at its lawn slot = the natural end-of-finale framing), then holds it
> forever; FINALE_PODIUM steady lerp (0.05) glides the camera into the frozen pose once then it stops. Verified
> live: mid-race (cam y −117) + fast lower descent (cam y −189) both keep the leader comfortably framed (not
> looming, not passing); at the finish the camera moved 0.000 units over 1.6 s (frozen), looking back at the
> staircase with the field lined up winner-first. tsc + build clean, 62/62 tests. No sim/golden/backend change.

---


Vlad msg 2080: "подумай как правильно приспособить эту лестницу в конце трека так что бы по ней
скатывались шары в конце гонки и выстраивались на лужайке в порядке окончания."
Approved look (sketch v9): mono-stringer switchback, B/W treads, metallic frame, railing on the LEFT of the
landing, path goes налево→направо. `/tmp/staircase_sketch.html` is the reference geometry.

## THE KEY INSIGHT — the descent already exists, it's just invisible
The current finale (finaleLineup.ts + Race3D courseReady/render-loop) ALREADY does exactly what Vlad wants,
cosmetically and fairness-safe — it was just made invisible (Vlad msg 1807, the iris/wire-rail scenery removed):
- Each marble, once it crosses the final gate (`finishedAt`), eases down its `troughPath`: drop through the
  end → slide **down-and-LEFT** (−side) → **U-turn at the LEFT** → roll back **RIGHT** (+side) along a floor at
  `yBot = end.y − (funnelDrop 2 + descent 4) = end.y − 6 = lawnY`.  → literally "сначала налево, потом направо".
- Then `podiumStep` physics settle it nose-to-tail into slot `slotIndexForId(Outcome.Finish, id)` — **winner
  first**. The 3D order == Standings order by construction (both read `Outcome.Finish`). Zero re-derivation.
- It is PRESENTATION of an already-decided result. Settlement reads only `Outcome.Finish` + `Outcome.Checkpoints`;
  the descent/lineup never feed the seed/outcome. **No sim change → no golden change → no backend change.**
So the staircase is NOT a new mechanism. It is the **visible body** of this existing descent. Systems-First:
reuse the lineup/order/stagger/easing; add the staircase mesh + reshape the descent path to step down it.

## Mapping the staircase onto the track-end frame (end, downDir)
Frame (already computed in courseReady): `end` = last centerline pt (SHIFTED); `downDir` = final tangent
(flattened); `side = (cdz,0,−cdx)` (queue long-axis); drop budget = 6 (= FINISH_DROP), `lawnY = end.y − 6`.
`halfWidth = max(4.5, queueExtent/2 + r)` — the lateral half-span the 8-marble queue needs.

| Staircase part (sketch)        | Track-end role                                   | Coords |
|--------------------------------|--------------------------------------------------|--------|
| Upper flight (descends, налево)| descend from track end toward −side & DOWN       | top at (end, end.y), foot at (−side·~halfW, end.y−3) |
| Turn landing (+ LEFT railing)  | the 180° turnaround at the LEFT (= old U-bend)    | at −side end, y ≈ end.y−3 (mid-height) |
| Lower flight (descends, направо)| descend from landing toward +side & DOWN to lawn | foot at (+side·~halfW, lawnY) |
| Lawn queue (winner-first)      | marbles line up in finishing order at the foot   | row along +side at lawnY (reuse troughSlots-style) |

Note the ONE change vs the current trough: today the slide does ALL 6 of the drop and the "floor" is flat. The
staircase splits the 6-drop across BOTH flights (≈3 each) with the landing at mid-height — matching the approved
sketch (two real descending flights + mid-landing). The lawn queue stays at `lawnY`.

## Plan
### A. finaleLineup.ts — new pure-math `staircasePath()` (keep everything else)
- Add `staircasePath(end, downDir, count, radius, gap, slotIndex, dims)` → marble-centre polyline that steps DOWN
  the upper flight nosing line (toward −side), crosses the landing, steps DOWN the lower flight (toward +side),
  then to the slot on the lawn. Built from the same step constants the mesh uses (shared module consts so path &
  mesh never drift — the sand-path lesson: one source for coupled geometry).
- KEEP `lineupOrder` / `slotIndexForId` (finishing order) and `pathLength` / `sampleAlongPath` (easing) verbatim.
- Lawn slots: a `staircaseSlots()` row along +side at `lawnY` at the lower-flight foot (mirror of `troughSlots`,
  no cradleRise — marbles rest ON the lawn, not in rails). Winner nearest the foot / +side end.
- Unit tests: path starts at `end`, ends at the slot; slot row is winner-first; monotonic descent; left-then-right
  lateral profile. (finaleLineup.ts is three.js-free and already unit-tested → add cases.)

### B. Race3D.tsx — `buildFinishStaircase(end, downDir, dims, marbleRadius)` (port the sketch)
- Port v9 geometry to the track-end frame, scaled to scene units (treads a few marble-widths wide; total drop 6;
  ~8+7 steps; rise ≈0.4): central zigzag mono-stringer, B/W alternating treads, turn-landing + LEFT railing.
- **Metallic frame WITHOUT a scene-wide env (regression guard):** the scene has NO `scene.environment` (sky bg +
  fog). Do NOT set `scene.environment` (it would alter the castle/track/park). Instead PMREM-generate a small env
  ONCE and assign it as `material.envMap` on the staircase steel materials only (stringer/landing-frame/railing/
  base-plate). Treads stay matte B/W (lit by the existing sun/hemisphere). Verify the rest of the scene is pixel-
  unchanged.
- Add the staircase to the scene in the **courseReady** block (it's seed-dependent: depends on `end`/`downDir`),
  right where the (now-removed) podium scenery used to go. Cast/receive shadows consistent with the park.

### C. Race3D.tsx — route the descent down the staircase
- Replace `troughPath(...)` with `staircasePath(...)` when filling `finalePaths` (same loop, same per-slot index).
- Keep the `finishedAt` stagger → marbles peel off and descend **one-by-one** in finishing order ("по очереди").
- Lineup on the lawn: simplest robust = ease each marble all the way to its `staircaseSlots()` slot (drop the
  podium-collision physics, which modelled rails/walls that no longer exist) — OR keep a light nose-to-tail settle
  on the lawn row. Decide after seeing it; start with pure path-ease to the slot (deterministic, no wall refs).
- Marbles roll (no-slip rotation) is already applied from frame-to-frame displacement → they visually roll down
  the steps for free.

### D. Verify (browser, full cycle)
- Build, deploy (rsync→castle-wg + castle compose overlay), poll health 200.
- Watch a full round to RACING→SETTLED; screenshot the finish: marbles descending the staircase one-by-one
  налево→направо, then lined up on the lawn winner-first. Confirm Standings order == 3D order. Confirm the rest of
  the scene (castle/gate/park) is visually unchanged (env-map regression check). Send Vlad.

## Fairness / scope
Display-only. `Outcome.Finish` + `Outcome.Checkpoints` and settlement untouched; no sim/golden/backend change.
Pure web change: `finaleLineup.ts` (+tests) and `Race3D.tsx`. `marbleSimulate`/verifier/WASM unaffected.

## One genuine product fork for Vlad (before building)
Marbles down the steps: **(1) roll smoothly** down the nosing line (clean, reads as "скатываются"), or
**(2) hop step-to-step** (more literal stairs, bouncier). Recommend (1) for a clean presentation; trivial to switch.

## Open mechanical detail (my discretion, will verify in-scene)
- Exact step count / rise / tread width so the footprint sits cleanly on the lawn (radius 42, ample) and the
  marbles (r≈0.8) look right on the treads. Start: tread width ≈ 3.5, run ≈ 0.7, rise ≈ 0.4, 8 up + 7 down.
- Confirm on-screen left/right matches "налево→направо" under the finale camera; mirror `side` sign if needed.
