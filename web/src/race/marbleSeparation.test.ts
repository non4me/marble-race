import { describe, expect, it } from "vitest";
import { separateOverlapsXZ, type XZPoint } from "./marbleSeparation";

const MIN_SEP = 1.6; // 2 * marble render radius (0.8)

function minPairDist(pts: XZPoint[]): number {
  let m = Infinity;
  for (let a = 0; a < pts.length; a++) {
    for (let b = a + 1; b < pts.length; b++) {
      const d = Math.hypot(pts[b].x - pts[a].x, pts[b].z - pts[a].z);
      if (d < m) m = d;
    }
  }
  return m;
}

describe("separateOverlapsXZ", () => {
  it("separates two coincident points to at least minSep within the production pass count", () => {
    // The coincident branch nudges along a stable unit axis (assumed d=1), so a
    // single pass only opens a 0.6 gap; a couple more passes converge to minSep.
    // Six passes (the production count) clears it comfortably.
    const pts: XZPoint[] = [
      { x: 5, z: 5 },
      { x: 5, z: 5 },
    ];
    separateOverlapsXZ(pts, MIN_SEP, 6);
    expect(minPairDist(pts)).toBeGreaterThanOrEqual(MIN_SEP * 0.99);
  });

  it("preserves the centroid (equal split) when separating a pair", () => {
    const pts: XZPoint[] = [
      { x: 0, z: 0 },
      { x: 0.2, z: 0 },
    ];
    separateOverlapsXZ(pts, MIN_SEP, 4);
    const cx = (pts[0].x + pts[1].x) / 2;
    const cz = (pts[0].z + pts[1].z) / 2;
    expect(cx).toBeCloseTo(0.1, 5);
    expect(cz).toBeCloseTo(0, 5);
  });

  it("fully separates a tight clump given enough passes", () => {
    // Eight marbles snapshotted onto nearly the same basin point.
    const pts: XZPoint[] = Array.from({ length: 8 }, (_, i) => ({
      x: Math.cos(i) * 0.05,
      z: Math.sin(i) * 0.05,
    }));
    separateOverlapsXZ(pts, MIN_SEP, 60);
    // Every pair is at least (almost) minSep apart — a clean rack, no merges.
    expect(minPairDist(pts)).toBeGreaterThanOrEqual(MIN_SEP * 0.99);
  });

  it("improves separation monotonically toward minSep with the production pass count", () => {
    const make = (): XZPoint[] => [
      { x: 0, z: 0 },
      { x: 0.1, z: 0.05 },
      { x: -0.05, z: 0.1 },
    ];
    const pts = make();
    const before = minPairDist(pts);
    separateOverlapsXZ(pts, MIN_SEP, 6);
    expect(minPairDist(pts)).toBeGreaterThan(before);
  });

  it("is a no-op on an already well-separated field", () => {
    const pts: XZPoint[] = [
      { x: 0, z: 0 },
      { x: 5, z: 0 },
      { x: 0, z: 5 },
    ];
    const snapshot = pts.map((p) => ({ ...p }));
    separateOverlapsXZ(pts, MIN_SEP, 6);
    pts.forEach((p, i) => {
      expect(p.x).toBeCloseTo(snapshot[i].x, 10);
      expect(p.z).toBeCloseTo(snapshot[i].z, 10);
    });
  });

  it("is deterministic frame-to-frame (no random jitter on coincident points)", () => {
    const seed = (): XZPoint[] => [
      { x: 1, z: 1 },
      { x: 1, z: 1 },
      { x: 1, z: 1 },
    ];
    const a = seed();
    const b = seed();
    separateOverlapsXZ(a, MIN_SEP, 6);
    separateOverlapsXZ(b, MIN_SEP, 6);
    a.forEach((p, i) => {
      expect(p.x).toBeCloseTo(b[i].x, 12);
      expect(p.z).toBeCloseTo(b[i].z, 12);
    });
  });
});
