import { describe, expect, it } from "vitest";
import type { Frame } from "../api/types";
import {
  acceleratedVirtualTime,
  buildPlaybackWarp,
  frameAt,
  leaderFinishVirtualTime,
  maxPosition,
  nodesFrameAt,
  normalizedFrameAt,
  points3DFrameAt,
  raceStartFromElapsed,
  scaledVirtualTime,
  standingsOrder,
  timelineDuration,
} from "./playback";

const tl: Frame[] = [
  { t: 0, positions: [0, 0] },
  { t: 1, positions: [10, 5] },
  { t: 2, positions: [20, 8] },
];

describe("timelineDuration", () => {
  it("is the last frame's time", () => {
    expect(timelineDuration(tl)).toBe(2);
  });
  it("is 0 for an empty timeline", () => {
    expect(timelineDuration([])).toBe(0);
  });
});

describe("scaledVirtualTime", () => {
  // 18.5s timeline compressed into a 12s RACING window: at the wall-clock end
  // the client must be exactly at the timeline's end, not 12/18.5 through it.
  it("reaches the full duration when the wall-clock window elapses", () => {
    expect(scaledVirtualTime(12, 12, 18.5)).toBeCloseTo(18.5);
  });
  it("scales proportionally mid-window", () => {
    expect(scaledVirtualTime(6, 12, 18.5)).toBeCloseTo(9.25);
  });
  it("clamps past the window to the duration", () => {
    expect(scaledVirtualTime(99, 12, 18.5)).toBe(18.5);
  });
  it("clamps negative elapsed to 0", () => {
    expect(scaledVirtualTime(-3, 12, 18.5)).toBe(0);
  });
  it("holds the final frame when there is no window", () => {
    expect(scaledVirtualTime(5, 0, 18.5)).toBe(18.5);
  });
});

describe("leaderFinishVirtualTime", () => {
  // 3-marble race: m1 finishes at t=2, m2 at t=3, m3 at t=4. Leader-finish = 2.
  // (The freeze-at-plateau convention: a marble's last-frame position is its
  // plateau, and it reaches it at the first frame where its position equals it.)
  const race: Frame[] = [
    { t: 0, positions: [0, 0, 0] },
    { t: 2, positions: [10, 6, 3] },
    { t: 3, positions: [10, 12, 7] },
    { t: 4, positions: [10, 12, 14] },
  ];
  it("returns the earliest plateau-reach across marbles", () => {
    expect(leaderFinishVirtualTime(race)).toBe(2);
  });
  it("returns null for an empty timeline", () => {
    expect(leaderFinishVirtualTime([])).toBeNull();
  });
  it("ignores marbles with a zero plateau (never raced)", () => {
    const onlySecondCounts: Frame[] = [
      { t: 0, positions: [0, 0] },
      { t: 1, positions: [0, 3] },
      { t: 5, positions: [0, 7] },
    ];
    // m1's plateau is 0 (skipped), m2 plateaus at t=5 (first frame == 7).
    expect(leaderFinishVirtualTime(onlySecondCounts)).toBe(5);
  });
  it("returns null when no marble ever finishes (all plateaus zero)", () => {
    expect(
      leaderFinishVirtualTime([
        { t: 0, positions: [0, 0] },
        { t: 1, positions: [0, 0] },
      ]),
    ).toBeNull();
  });
});

describe("acceleratedVirtualTime", () => {
  // 100s timeline compressed into a 100s wall-clock window, leader finishes at
  // virtual t=60. With boostFactor=4 the post-leader stretch (40 virtual seconds
  // remaining) plays out in 40/4 = 10 wall-clock seconds.
  const duration = 100;
  const raceSec = 100;
  const boostAt = 60;
  const factor = 4;

  it("matches scaledVirtualTime before the leader-finish cutoff", () => {
    // At wall-clock 30s we should still be in 1× — virtual time = 30.
    expect(acceleratedVirtualTime(30, raceSec, duration, boostAt, factor)).toBeCloseTo(30);
  });

  it("hits the cutoff exactly at boostAt", () => {
    // kSec = 60s wall-clock for this 1:1 mapping; virtual time = 60.
    expect(acceleratedVirtualTime(60, raceSec, duration, boostAt, factor)).toBeCloseTo(60);
  });

  it("compresses the post-leader stretch by the boost factor", () => {
    // 5 wall-clock seconds past the cutoff = 5 * 4 = 20 virtual seconds past
    // boostAt → 80 total. The remaining 20 virtual seconds clear in 5s wall-clock.
    expect(acceleratedVirtualTime(65, raceSec, duration, boostAt, factor)).toBeCloseTo(80);
    expect(acceleratedVirtualTime(70, raceSec, duration, boostAt, factor)).toBeCloseTo(100);
  });

  it("holds at duration once virtual time tops out", () => {
    // Wall-clock 80s is well past the compressed finish; virtual time clamps to 100.
    expect(acceleratedVirtualTime(80, raceSec, duration, boostAt, factor)).toBe(100);
    // Stays held at the wall-clock window end too.
    expect(acceleratedVirtualTime(100, raceSec, duration, boostAt, factor)).toBe(100);
  });

  it("clamps negative elapsed to 0", () => {
    expect(acceleratedVirtualTime(-5, raceSec, duration, boostAt, factor)).toBe(0);
  });

  it("falls back to plain scaling when boostAt is null (no leader detected)", () => {
    expect(acceleratedVirtualTime(50, raceSec, duration, null, factor)).toBeCloseTo(50);
  });

  it("falls back to plain scaling when boostFactor is <= 1", () => {
    expect(acceleratedVirtualTime(80, raceSec, duration, boostAt, 1)).toBeCloseTo(80);
  });

  it("falls back to plain scaling when boostAt is out of range", () => {
    expect(acceleratedVirtualTime(80, raceSec, duration, 0, factor)).toBeCloseTo(80);
    expect(acceleratedVirtualTime(80, raceSec, duration, duration, factor)).toBeCloseTo(80);
  });

  it("holds at duration when there is no wall-clock window", () => {
    expect(acceleratedVirtualTime(5, 0, duration, boostAt, factor)).toBe(duration);
  });

  it("preserves finish-order monotonicity (output never decreases)", () => {
    // Sweep wall-clock from 0 to 1.5× the window; virtual time must be monotone
    // non-decreasing — finish order is purely a function of virtual time, so any
    // dip would visibly un-finish marbles. (This is the fairness contract.)
    let prev = -1;
    for (let s = 0; s <= raceSec * 1.5; s += 0.25) {
      const v = acceleratedVirtualTime(s, raceSec, duration, boostAt, factor);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe("raceStartFromElapsed", () => {
  // A client joining 30s into the server's RACING phase must anchor its start
  // 30s in the past, so the very next virtualTimeFor lands at the server's
  // position — not at 0 (the mid-race "replay from the top" bug).
  it("anchors the start back by the server's elapsed time", () => {
    const now = 100_000;
    const start = raceStartFromElapsed(now, 30_000);
    expect(start).toBe(70_000);
    // (now - start) fed through the same window the server uses recovers the
    // server's virtual position: 30s into an 85s window over a 90s timeline.
    const virtual = scaledVirtualTime((now - start) / 1000, 85, 90);
    expect(virtual).toBeCloseTo((90 * 30) / 85);
    expect(virtual).toBeGreaterThan(0);
  });
  it("starts a fresh round (elapsed 0) at the top", () => {
    const now = 100_000;
    expect(raceStartFromElapsed(now, 0)).toBe(now);
  });
  it("treats negative/absent elapsed as 0", () => {
    const now = 100_000;
    expect(raceStartFromElapsed(now, -5)).toBe(now);
  });
});

describe("maxPosition", () => {
  it("finds the furthest position", () => {
    expect(maxPosition(tl)).toBe(20);
  });
  it("never returns 0", () => {
    expect(maxPosition([])).toBe(1);
  });
});

describe("frameAt", () => {
  it("returns an exact frame at its time", () => {
    expect(frameAt(tl, 1)).toEqual([10, 5]);
  });
  it("interpolates between frames at the midpoint", () => {
    expect(frameAt(tl, 1.5)).toEqual([15, 6.5]);
  });
  it("clamps below the start", () => {
    expect(frameAt(tl, -5)).toEqual([0, 0]);
  });
  it("clamps past the end", () => {
    expect(frameAt(tl, 99)).toEqual([20, 8]);
  });
});

describe("normalizedFrameAt", () => {
  it("scales positions to a 0..1 fraction of the furthest point", () => {
    expect(normalizedFrameAt(tl, 2)).toEqual([1, 0.4]); // 20/20, 8/20
  });
});

const tl3d: Frame[] = [
  { t: 0, positions: [0, 0], points: [[0, 0, 0], [10, 0, 0]] },
  { t: 2, positions: [1, 1], points: [[2, 0, 0], [10, 4, 0]] },
];

describe("points3DFrameAt", () => {
  it("returns [] when frames lack points", () => {
    expect(points3DFrameAt([{ t: 0, positions: [0] }], 0)).toEqual([]);
  });
  it("returns first frame at/under start", () => {
    expect(points3DFrameAt(tl3d, -1)).toEqual([[0, 0, 0], [10, 0, 0]]);
  });
  it("clamps to last frame past the end", () => {
    expect(points3DFrameAt(tl3d, 99)).toEqual([[2, 0, 0], [10, 4, 0]]);
  });
  it("lerps each component at the midpoint", () => {
    expect(points3DFrameAt(tl3d, 1)).toEqual([[1, 0, 0], [10, 2, 0]]);
  });
});

const tlNodes: Frame[] = [
  {
    t: 0,
    positions: [0],
    nodes: [
      { kind: "seesaw", a: [0, 0, 0], b: [0, 0, 4], scale: 1.5, active: true },
      { kind: "barrier", a: [5, 0, 0], b: [5, 3, 0], scale: 2, active: false },
    ],
  },
  {
    t: 2,
    positions: [1],
    nodes: [
      { kind: "seesaw", a: [0, 0, 0], b: [0, -2, 4], scale: 1.5, active: true },
      { kind: "barrier", a: [5, 0, 0], b: [5, 3, 0], scale: 2, active: true },
    ],
  },
];

describe("nodesFrameAt", () => {
  it("returns [] when frames carry no node states", () => {
    expect(nodesFrameAt([{ t: 0, positions: [0] }], 0)).toEqual([]);
  });
  it("returns the first frame at/under start", () => {
    expect(nodesFrameAt(tlNodes, -1)[0].b).toEqual([0, 0, 4]);
  });
  it("clamps to the last frame past the end", () => {
    expect(nodesFrameAt(tlNodes, 99)[0].b).toEqual([0, -2, 4]);
  });
  it("lerps the numeric channels at the midpoint", () => {
    // seesaw free end bends from y=0 to y=-2 → y=-1 halfway.
    expect(nodesFrameAt(tlNodes, 1)[0].b).toEqual([0, -1, 4]);
  });
  it("takes the discrete active flag from the nearer frame", () => {
    // barrier flips false→true across the span; at 75% through, the upper frame wins.
    expect(nodesFrameAt(tlNodes, 1.5)[1].active).toBe(true);
    // ...and at 25% through, the lower frame's value holds.
    expect(nodesFrameAt(tlNodes, 0.5)[1].active).toBe(false);
  });
});

describe("standingsOrder", () => {
  // A 3-marble race where the gate-crossing order (finishOrder) DIFFERS from the
  // live descent order: marble 1 leads the descent, but marble 2 crosses the
  // final gate first (e.g. it took a faster line through the basin). The panel
  // must show the LIVE order during the descent and only promote a marble into
  // its authoritative finish slot once it has actually finished (plateaued).
  //   t=0  all at the top
  //   t=1  descending: m1 ahead of m2 ahead of m3
  //   t=2  m1 & m2 have crossed (frozen at 1.0); m3 still rolling
  //   t=3  everyone finished
  const race: Frame[] = [
    { t: 0, positions: [0, 0, 0] },
    { t: 1, positions: [0.5, 0.3, 0.1] },
    { t: 2, positions: [1.0, 1.0, 0.6] },
    { t: 3, positions: [1.0, 1.0, 1.0] },
  ];
  const finish = [2, 1, 3]; // authoritative gate-crossing order, winner first

  it("ranks by live descent position before anyone finishes", () => {
    // Matches the balls on screen, NOT the eventual finish order.
    expect(standingsOrder(race, 3, 1, finish)).toEqual([1, 2, 3]);
  });

  it("promotes finished marbles into their authoritative finish slots", () => {
    // m1 & m2 have plateaued: they take finish order [2,1]; m3 still racing, last.
    expect(standingsOrder(race, 3, 2, finish)).toEqual([2, 1, 3]);
  });

  it("equals the full finish order once every marble has finished", () => {
    expect(standingsOrder(race, 3, 3, finish)).toEqual([2, 1, 3]);
  });

  it("falls back to pure position order when no finish order is known", () => {
    expect(standingsOrder(race, 3, 1, undefined)).toEqual([1, 2, 3]);
  });
});

describe("buildPlaybackWarp", () => {
  // One marble, two equal-dt 3D intervals: slow (1 unit/s) then fast (10 units/s).
  // Raw apparent-speed ratio is 10×; the warp must compress it (Vlad msg 2272).
  const slowFast = [
    { t: 0, positions: [0], points: [[0, 0, 0]] },
    { t: 1, positions: [0.1], points: [[1, 0, 0]] },
    { t: 2, positions: [1], points: [[11, 0, 0]] },
  ];

  // Invert the monotonic warp: smallest elapsed whose virtual time ≥ target.
  function wallAt(warp: { virtualAt: (e: number) => number }, targetV: number, raceSec: number) {
    let lo = 0;
    let hi = raceSec;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (warp.virtualAt(mid) >= targetV) hi = mid;
      else lo = mid;
    }
    return hi;
  }

  it("pins the endpoints: 0→0 and raceSec→duration (bijection, no end snap)", () => {
    const warp = buildPlaybackWarp(slowFast, 12);
    expect(warp.virtualAt(0)).toBe(0);
    expect(warp.virtualAt(12)).toBeCloseTo(2);
    expect(warp.virtualAt(-5)).toBe(0); // clamps before the start
    expect(warp.virtualAt(99)).toBeCloseTo(2); // clamps past the end
  });

  it("is monotonically non-decreasing across the window", () => {
    const warp = buildPlaybackWarp(slowFast, 12);
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const v = warp.virtualAt((i / 100) * 12);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });

  it("compresses the apparent-speed range vs raw playback", () => {
    const raceSec = 12;
    const warp = buildPlaybackWarp(slowFast, raceSec);
    // Wall-clock each interval occupies after warping.
    const wallMid = wallAt(warp, 1, raceSec); // virtual t=1 = the slow/fast boundary
    const wallSlow = wallMid - 0; // arc 1 traversed in this span
    const wallFast = raceSec - wallMid; // arc 10 traversed in this span
    const appSlow = 1 / wallSlow; // apparent units/sec on screen
    const appFast = 10 / wallFast;
    const appRatio = appFast / appSlow;
    // Raw ratio is 10× (10 u/s vs 1 u/s); warped ratio is far smaller and never
    // exceeds the clamp band VMAX/VMIN = 1.9/0.5 = 3.8×.
    expect(appRatio).toBeLessThan(10);
    expect(appRatio).toBeLessThanOrEqual(3.8 + 1e-6);
    // The fast interval is slowed (gets MORE wall-clock than its 1:1 half-share),
    // the slow interval sped up (LESS) — the whole point of taming the spike.
    expect(wallFast).toBeGreaterThan(raceSec / 2);
    expect(wallSlow).toBeLessThan(raceSec / 2);
  });

  it("skips a frozen interval almost instantly (zero arc → ~zero wall-clock)", () => {
    // m0 races 0→1→1 (freezes after t=1); m1 is the moving subject the whole time.
    const withFreeze = [
      { t: 0, positions: [0, 0], points: [[0, 0, 0], [0, 5, 0]] },
      { t: 1, positions: [1, 0.5], points: [[5, 0, 0], [0, 6, 0]] },
      { t: 2, positions: [1, 1], points: [[5, 0, 0], [0, 7, 0]] },
    ];
    const warp = buildPlaybackWarp(withFreeze, 10);
    // Both intervals still move SOME marble (subject = max displacement), so the
    // warp stays a proper bijection and never stalls.
    expect(warp.virtualAt(0)).toBe(0);
    expect(warp.virtualAt(10)).toBeCloseTo(2);
    expect(warp.virtualAt(5)).toBeGreaterThan(0);
    expect(warp.virtualAt(5)).toBeLessThan(2);
  });

  it("falls back to linear scaling for a positions-only (2D) timeline", () => {
    const oval = [
      { t: 0, positions: [0, 0] },
      { t: 1, positions: [0.3, 0.2] },
      { t: 2, positions: [1, 1] },
    ];
    const warp = buildPlaybackWarp(oval, 8);
    expect(warp.virtualAt(0)).toBe(0);
    expect(warp.virtualAt(8)).toBeCloseTo(2);
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const v = warp.virtualAt((i / 20) * 8);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });

  it("falls back to scaledVirtualTime for degenerate input", () => {
    const single = [{ t: 0, positions: [0], points: [[0, 0, 0]] }];
    const warp1 = buildPlaybackWarp(single, 5);
    expect(warp1.virtualAt(2.5)).toBe(scaledVirtualTime(2.5, 5, 0));
    const warp2 = buildPlaybackWarp(slowFast, 0); // non-positive window
    expect(warp2.virtualAt(1)).toBe(scaledVirtualTime(1, 0, 2));
  });
});
