# Motion & Camera Analysis (Vlad msg 2323)

Four reported problems, all **display-only** (no sim/golden/fairness impact — the
authoritative timeline `Outcome.Finish`+`Checkpoints` is untouched; everything
below is client render/camera pacing):

1. Camera jitter — sharp zoom in/out during the race.
2. Leader leaves frame.
3. Unjustified slow/speed of marbles (esp. the leader) → reads as manipulation.
4. Lag/stutter when marbles line up on the podium (finale).

## Pipeline map
- `playback.ts` — interpolates the revealed timeline at a virtual time. `buildPlaybackWarp` (msg 2272) reparametrizes wall→virtual time. `points3DFrameAt` LERPs marble world points between 30 Hz samples.
- `RoundView.tsx` — builds the warp per round; `getVirtualTime` = `warp.virtualAt(elapsed)`.
- `cameraStateMachine.ts` — picks DRUM_FOCUS / RELEASE_PAN / START_ENSEMBLE / LEAD_TRACK / FINALE_PODIUM; per-state steady lerp + SNAP envelope on *state* change only.
- `cameraRig.ts::computeLeadAheadRig` — the LEAD_TRACK target: `pos = leaderPos + tan*40 + UP*16`, `look = lerp(leaderPos, centroid, 0.25)+UP`.
- `Race3D.tsx` ~4583 race playback; ~4776 LEAD_TRACK; ~4787 FINALE_PODIUM (the static pose I edited for the angle work).

## Root causes

### #1 Camera jitter (sharp zoom in/out)
`computeLeadAheadRig` recomputes a RAW target every frame; the only smoothing is the 0.11 lerp, and SNAP only fires on *state* changes — not on target jumps **inside** LEAD_TRACK. Three jump sources:
- **Leader-index switch on overtakes.** Races are *tuned* for 1–5 lead changes (msg 1648). Each time `leaderI` flips to a different marble, `leaderPos` teleports laterally → `pos`/`look` jump → lurch. Happens several times per race **by design**.
- **Discrete tangent.** `progressAndTangent` returns the nearest *segment's* tangent (no interpolation). Crossing a centreline segment flips the tangent stepwise; `pos = leaderPos + tan*40` magnifies even a few-degree flip into a ~metres camera swing. The msg-2124 doubling (20→40) **doubled this jump magnitude** too.
- **Centroid jumps** as marbles finish (leave `liveSep`, enter podium) — drags the `look` lerp.

### #2 Leader leaves frame
`look = lerp(leaderPos, centroid, 0.25)` aims 25 % toward the centroid; with a fast leader ahead of a spread field the aim sits behind the leader → it drifts to the edge. Combined with the eased camera lagging a *jumping* target (above), the leader exits frame on sharp tangent swings / right after an overtake.

### #3 Unjustified speed (perceived manipulation) — TWO mechanisms
- **(a) Camera zoom/jitter (dominant, perceptual).** On-screen speed = world speed × projection scale ∝ 1/view-distance. When the camera jitters/zooms (#1), a *constant-world-speed* leader visibly speeds up / slows down. To a bettor this reads as ball manipulation. **Fixing #1 removes most of #3.**
- **(b) The msg-2272 time-warp couples the leader to the field.** `buildPlaybackWarp` paces wall-clock by `frameMaxArc` = the **fastest single marble** each interval. When *any* (e.g. trailing) marble spikes >1.9× median, that interval is stretched → virtual time slows → the steadily-moving **leader appears to decelerate with no cause**; lulls <0.5× speed it up. So another marble's motion modulates the leader's apparent speed — literally the artifact reported. (Mid-range intervals 0.5–1.9× are unwarped, so it's intermittent — matches "иногда".) The warp tamed the camera-can't-keep-up spikes but introduced this.

### #4 Finale podium lag
- **Render load at the new low/pulled-back finale camera (likely primary, my recent change).** At 5°/distK 1.0 framing the whole-finish, the camera now sees the *entire* track receding + all scenery/park/castle → many more draw calls / overdraw than the old tight 25° shot → frame drops exactly at the finale.
- **Per-frame finale garbage (secondary, my change).** FINALE_PODIUM allocates `framePts = [...slots, entry, end]` + Vector3s every frame; `sampleAlongPath`/`np=[…]` allocate per finished marble per frame → GC hitches during the descent.
- To confirm primary: chrome-devtools performance trace at the finale.

## Fix plan (display-only; measure before/after, one lever at a time)
1. **Camera smoothing (fixes #1, #2, most of #3a).** In `computeLeadAheadRig`/its caller: (a) interpolate the leader tangent along arc length instead of nearest-segment; (b) low-pass filter the leader anchor + tangent across frames so an overtake/segment flip eases instead of teleports; (c) aim the look directly at (or much closer to) the leader; (d) optionally widen standoff slightly with speed so a fast leader zooms *out*, not in. Keep heavy temporal smoothing so screen-space speed is stable.
2. **Neutralise the warp's leader coupling (#3b).** Re-pace on a smoothed global subject (centroid/median field progress) rather than the single fastest marble — or soften the clamp band — so no one marble distorts the leader. Validate the bijection + SETTLED alignment unit tests still hold.
3. **Finale perf (#4).** Perf-trace; then reduce in-frame geometry (distance fog / tighter framing) and kill per-frame finale allocations (hoist `framePts`/scratch vectors).

Verify each on the live finale via the real-Chrome poll-SETTLED catcher; deploy after each; commit when Vlad signs off.
