// Cosmetic de-overlap for the resting finish pile.
//
// The sim freezes each finished marble at its OWN finish-line crossing instant,
// so several marbles get snapshotted onto nearly the same spot. The live solver
// keeps bodies >2r apart, but the frozen RENDER points ignore each other — so
// without this the doubled-radius balls visibly merge in the basin. A few
// Gauss-Seidel passes in the horizontal (XZ) plane spread them into a clean
// rack. This is PURELY cosmetic: render positions are reset from the authoritative
// frame points every tick (so it never drifts), and the settled finish order is
// untouched. Well-separated live marbles are a no-op.

// Anything with mutable x/z fields — THREE.Vector3 satisfies this, so the render
// loop can pass marble positions directly and have them moved in place.
export interface XZPoint {
  x: number;
  z: number;
}

// separateOverlapsXZ pushes any pair closer than minSep apart along their
// connecting axis, splitting the correction equally between the two (equal-mass
// behaviour). Coincident points get a deterministic per-pair axis so the push is
// stable frame-to-frame (no jitter). Mutates the points in place.
export function separateOverlapsXZ(points: XZPoint[], minSep: number, passes = 6): void {
  for (let pass = 0; pass < passes; pass++) {
    for (let a = 0; a < points.length; a++) {
      for (let b = a + 1; b < points.length; b++) {
        const pa = points[a];
        const pb = points[b];
        let dx = pb.x - pa.x;
        let dz = pb.z - pa.z;
        let d = Math.sqrt(dx * dx + dz * dz);
        if (d >= minSep) continue;
        if (d < 1e-4) {
          // Coincident: pick a stable per-pair axis so the push is deterministic.
          dx = Math.cos(a + b * 1.7);
          dz = Math.sin(a + b * 1.7);
          d = 1;
        }
        const push = (minSep - d) * 0.5;
        const nx = dx / d;
        const nz = dz / d;
        pa.x -= nx * push;
        pa.z -= nz * push;
        pb.x += nx * push;
        pb.z += nz * push;
      }
    }
  }
}
