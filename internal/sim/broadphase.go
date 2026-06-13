package sim

import "math"

// aabb is an axis-aligned bounding box used by resolveStatic to skip Contact
// tests against colliders the marble's bounding sphere obviously can't touch.
//
// Determinism contract: the AABB cull is a pure boolean of float comparisons,
// so it adds no rounding to the physics — when the cull says "test", Contact
// is called with the exact same inputs as the brute-force loop and produces
// bit-identical outputs. Skipping the call is equivalent to: Contact would
// have returned hit=false (provable because the marble's sphere lies outside
// the collider's AABB, and any contact requires the sphere to overlap the
// collider's body, which is contained in its AABB).
//
// Per-axis unboundedness is encoded with ±math.Inf on the corresponding lo/hi
// component: IEEE-754 comparisons with ±Inf are deterministic across native
// and wasm, so an Inf-on-X bound always satisfies the X overlap test without a
// branch. Plane sets infinite=true as a whole-AABB shortcut (skips all six
// comparisons); Tube sets Inf on X and Z (it's only bounded in its axis
// direction); Sphere/Capsule/Box are fully finite.
type aabb struct {
	lo, hi   Vec3
	infinite bool
}

// colliderBounds returns the world-space AABB of c. For Plane it returns the
// infinite marker (planes are unbounded along their face — culling would
// require a per-marble half-space test, which is what Plane.Contact already
// does cheaply, so there's no win in pre-filtering it).
//
// Determinism contract: only +, -, *, comparisons (via abs/min/max on float64s)
// — same op-set the rest of the sim uses, so the bounds are bit-identical
// native vs wasm.
func colliderBounds(c Collider) aabb {
	switch v := c.(type) {
	case Plane:
		return aabb{infinite: true}
	case Sphere:
		return aabb{
			lo: Vec3{v.C0.X - v.R0, v.C0.Y - v.R0, v.C0.Z - v.R0},
			hi: Vec3{v.C0.X + v.R0, v.C0.Y + v.R0, v.C0.Z + v.R0},
		}
	case Capsule:
		// Swept-sphere along A→B: endpoint hull padded by R0 on every face.
		return aabb{
			lo: Vec3{min2(v.A.X, v.B.X) - v.R0, min2(v.A.Y, v.B.Y) - v.R0, min2(v.A.Z, v.B.Z) - v.R0},
			hi: Vec3{max2(v.A.X, v.B.X) + v.R0, max2(v.A.Y, v.B.Y) + v.R0, max2(v.A.Z, v.B.Z) + v.R0},
		}
	case Tube:
		// Open-ended INNER cylinder. The hit region is "marble is in the axial
		// span [A,B] AND its distance from the axis line exceeds R0-r" — i.e.,
		// anywhere outside the bore, all the way out to infinity perpendicular
		// to the axis. So only the AXIS direction admits a finite bound; the
		// two perpendicular world axes must stay ±Inf or we'd false-cull a
		// marble that was flung far off-axis but still in-span (which Tube
		// SHOULD push back inward).
		//
		// For an axis-aligned tube the axis direction is the one where A != B,
		// and the other two are constant — we apply a finite bound only on
		// that axis. For an OBLIQUE tube (axis has nonzero components on more
		// than one world axis) the in-span slab projects onto every world axis
		// as the full real line, so we leave all three ±Inf and the tube is
		// always tested (no broadphase win, full correctness). No production
		// course today uses oblique tubes.
		lo := Vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
		hi := Vec3{math.Inf(1), math.Inf(1), math.Inf(1)}
		dx := v.B.X != v.A.X
		dy := v.B.Y != v.A.Y
		dz := v.B.Z != v.A.Z
		// Count nonzero-span world axes — exactly one means axis-aligned.
		switch {
		case dy && !dx && !dz:
			lo.Y, hi.Y = min2(v.A.Y, v.B.Y), max2(v.A.Y, v.B.Y)
		case dx && !dy && !dz:
			lo.X, hi.X = min2(v.A.X, v.B.X), max2(v.A.X, v.B.X)
		case dz && !dx && !dy:
			lo.Z, hi.Z = min2(v.A.Z, v.B.Z), max2(v.A.Z, v.B.Z)
		}
		// No span padding: Tube.Contact returns hit=false strictly when
		// tParam ∈ [0,1], which for an axis-aligned tube is exactly
		// p[axis] ∈ [min, max]. Body-sphere bounds (p ± r) overlap a
		// zero-padded segment span iff some point in the sphere lies inside
		// the span — which is iff the centre is within r of the span — which
		// is iff Contact COULD return hit at that p. So the unpadded span is
		// already maximally tight while still conservative.
		return aabb{lo: lo, hi: hi}
	case Box:
		// OBB → world-AABB: for each world axis i, the extent is
		// Σ_j |Axes[j][i]| * Half[j]. Equivalent to enumerating all 8 corners and
		// taking min/max, but O(1) instead of O(8).
		ex := abs(v.Axes[0].X)*v.Half.X + abs(v.Axes[1].X)*v.Half.Y + abs(v.Axes[2].X)*v.Half.Z
		ey := abs(v.Axes[0].Y)*v.Half.X + abs(v.Axes[1].Y)*v.Half.Y + abs(v.Axes[2].Y)*v.Half.Z
		ez := abs(v.Axes[0].Z)*v.Half.X + abs(v.Axes[1].Z)*v.Half.Y + abs(v.Axes[2].Z)*v.Half.Z
		return aabb{
			lo: Vec3{v.Center.X - ex, v.Center.Y - ey, v.Center.Z - ez},
			hi: Vec3{v.Center.X + ex, v.Center.Y + ey, v.Center.Z + ez},
		}
	}
	// Unknown collider implementation (e.g. a future custom Collider added via
	// the public interface): conservatively never cull. The world stays
	// correct; only the speed-up is forfeited until colliderBounds learns the
	// new type.
	return aabb{infinite: true}
}

// overlapsSphereBounds reports whether the given AABB overlaps the body-sphere
// AABB defined by its centre p and radius r. An infinite AABB always overlaps
// (returns true), which is the cheap fast path for Plane.
//
// Returns true means "may contact — call Contact"; false means "cannot
// contact — safe to skip".
func (b aabb) overlapsSphereBounds(p Vec3, r float64) bool {
	if b.infinite {
		return true
	}
	return b.hi.X >= p.X-r && b.lo.X <= p.X+r &&
		b.hi.Y >= p.Y-r && b.lo.Y <= p.Y+r &&
		b.hi.Z >= p.Z-r && b.lo.Z <= p.Z+r
}

// min2 / max2 are the two-arg min/max on float64. We define them locally rather
// than using the builtins so the sim stays explicit about its op-set (and so a
// reviewer can see at a glance that no NaN/Inf semantics differ from wasm —
// the inputs are always finite collider coordinates).
func min2(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}

func max2(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}
