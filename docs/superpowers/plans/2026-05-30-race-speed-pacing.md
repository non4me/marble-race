# Race speed pacing — tame the apparent-speed range (display-only)

Vlad msg 2272: "better calculate marble speed during the race. Cap the max
speed (camera can't react to sharp accelerations), it's also often too slow.
Worse: marbles sometimes accelerate with no visible cause (clear anomaly). Want
a dynamic, exciting race with overtakes and no anomalies."

## Diagnosis (measured on a live RACING timeline, round b3eb2e5fddf8)

- Timeline is a clean **30 Hz** sample (Δt = 0.0333 s uniform), 1821 frames,
  virtual duration 60.7 s, played ~1:1 (race_ms ≈ duration via the SP9 #115
  racing-dwell override).
- **3D speed range is huge:** median 6.2 u/s, p90 17.6, p99 29.8, **max 37.7**,
  min ~0. That ~6× spread is the whole problem:
  - the 20–38 u/s bursts = "camera can't keep up" + read as "sudden
    acceleration with no cause";
  - the near-0 moments = "too slow / drags".
- **No teleports**: max displacement is 1.26 units/frame — continuous, not a
  position discontinuity. So the "acceleration without reason" is *unbounded
  apparent speed on steep sections*, NOT a sim teleport/energy bug. The big
  frame-to-frame speed jumps are mostly finishers freezing (speed→0) plus
  genuine fast descents.

Conclusion: the fix is **display-only pacing**, not a sim change. The mean
apparent speed is fixed (totalArc / raceWindow — the field must cover the course
in the window), so we can't lower the average; we **compress the distribution**
toward the mean: cap the spikes, lift the dead spots, keep mid-range variation
for excitement. Finish order, overtakes, relative positions and the total window
are all preserved → zero fairness impact, no golden regen.

## Where

`web/src/race/playback.ts` + `web/src/race/RoundView.tsx`. The single chokepoint
is `virtualTimeFor()` → `acceleratedVirtualTime(elapsed, raceSec, duration, …)`,
which feeds BOTH the 2D lane draw and the 3D `getVirtualTime`. Replace that call
with a precomputed per-round **playback warp** (memoized on round_id like
`boostAt`). No Race3D change; no camera change initially (lead-ahead rig at
lerp 0.11 already tracks — re-evaluate after the speed cap).

## The warp (reparametrize wall-clock → virtual time)

For each 30 Hz interval i, the camera-subject "arc" = the **max single-marble 3D
displacement** in that interval (so nothing on screen ever zooms; finishers
freeze at 0 and don't inflate it). Allocate wall-clock weight

    w_i ∝ clamp(arc_i, loArc, hiArc) ^ GAMMA          (GAMMA ≈ 0.6)

then normalise Σ w_i = raceSec and build a cumulative table; `virtualAt(elapsed)`
binary-searches it and lerps within the interval. Apparent speed then scales as
`arc_i^(1-GAMMA)`, so a 6× raw range compresses to ~2× (max apparent ≈ 2× mean,
~11–12 u/s) — camera-trackable — while slow stretches are sped up. GAMMA=0 is
today's 1:1; GAMMA=1 is dead-constant (robotic). The `loArc/hiArc` clamp hard-
bounds the extremes (kills the worst zoom, prevents skipping near-still spans).

Subsumes the SP9 #61 post-leader boost: once the leader freezes, the warp paces
on the next fastest marble, so the tail never drags. 2D oval / point-less
timelines fall back to scalar `positions` deltas; degenerate timelines fall back
to `acceleratedVirtualTime`.

### Sync safety
The warp is a bijection [0, raceSec] → [0, duration] (Σ w_i = raceSec), so the
client reaches virtual-end exactly at the server's SETTLED (race_ms window) — no
end snap. A mid-race joiner anchored via race_elapsed_ms maps through the same
warp → all viewers agree; the server does no rendering, only the timeline +
finish order matter and both are untouched.

## Steps
1. `buildPlaybackWarp(tl, raceSec, opts)` in playback.ts (+ unit tests:
   monotonic, endpoints 0→0 and raceSec→duration, range-compression, fallback).
2. Wire into RoundView: memoize warp per round_id; `virtualTimeFor` uses it.
3. Build/test; deploy; browser-verify a live race (smoother pace, camera holds,
   overtakes readable). Tune GAMMA / clamps.
4. If the camera still lags on the (now-capped) fast bits, bump LEAD_TRACK lerp
   or add velocity lead — as a separate, measured change.

## Out of scope (would be a sim change → confirm with Vlad first)
True physics velocity damping / friction retune, or adding overtakes that the
sim doesn't already produce — these alter outcomes → new course version + golden
regen (linux/amd64) + fairness sweep. Only if the display pacing doesn't satisfy.
