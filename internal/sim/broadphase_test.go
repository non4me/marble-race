package sim

import (
	"math/rand"
	"testing"
)

// TestColliderBoundsAreConservative asserts the cull contract: whenever
// Contact reports a hit, the body-sphere AABB MUST overlap the collider AABB
// (otherwise resolveStatic would skip a real contact and the simulation would
// drift from the goldens). We scan a 3-D grid of marble positions around each
// collider type and check this invariant on every point where Contact returns
// hit=true.
func TestColliderBoundsAreConservative(t *testing.T) {
	const r = 0.45 // a representative marble radius

	cases := []struct {
		name string
		c    Collider
	}{
		{"Plane y=0", Plane{N: Vec3{0, 1, 0}, D: 0}},
		{"Sphere bumper", Sphere{C0: Vec3{1.5, 2.5, -0.5}, R0: 0.8}},
		{"Capsule rail", Capsule{A: Vec3{-1, 0, 0}, B: Vec3{2, 1, 0.5}, R0: 0.3}},
		{"Tube bore", Tube{A: Vec3{0, 5, 0}, B: Vec3{0, 0, 0}, R0: 2.0}},
		{"Box ramp", Box{
			Center: Vec3{0, 1, 0},
			Half:   Vec3{1.5, 0.2, 0.6},
			Axes:   [3]Vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}},
		}},
		{"Box rotated 30°", Box{
			Center: Vec3{0.5, 0.5, 0.1},
			Half:   Vec3{0.8, 0.4, 0.3},
			Axes: [3]Vec3{
				{0.8660254037844387, 0.5, 0}, // cos30, sin30, 0
				{-0.5, 0.8660254037844387, 0},
				{0, 0, 1},
			},
		}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b := colliderBounds(tc.c)
			rng := rand.New(rand.NewSource(1))
			// Sample 4000 random marble positions in a generous box around the origin.
			hits := 0
			for i := 0; i < 4000; i++ {
				p := Vec3{
					rng.Float64()*10 - 5,
					rng.Float64()*10 - 2,
					rng.Float64()*10 - 5,
				}
				_, _, hit := tc.c.Contact(p, r)
				if !hit {
					continue
				}
				hits++
				if !b.overlapsSphereBounds(p, r) {
					t.Fatalf("Contact hit at p=%+v but bounds %+v don't overlap body sphere (r=%v) — cull would skip a real contact", p, b, r)
				}
			}
			if hits == 0 && !b.infinite {
				t.Fatalf("no hits sampled — test fixture too far from collider; widen the sample box")
			}
		})
	}
}

// TestStepIsBitIdenticalToBruteForce asserts that the broadphase-using Step
// produces byte-identical Bodies to a brute-force Step on a representative
// course. Bit-identity here is what makes the provably-fair gate hold —
// TestGolden3DOutcome is the canonical end-to-end check, but this is a tight
// targeted assertion so a regression points straight at the broadphase
// without waiting for a 13-course golden sweep.
func TestStepIsBitIdenticalToBruteForce(t *testing.T) {
	build := func() *World {
		return &World{
			Gravity:     Vec3{0, -9.81, 0},
			Radius:      0.45,
			Restitution: 0.2,
			Friction:    0.05,
			SubSteps:    4,
			Colliders: []Collider{
				Plane{N: Vec3{0, 1, 0}, D: 0},
				Box{
					Center: Vec3{0, 0.5, 0},
					Half:   Vec3{2, 0.1, 2},
					Axes:   [3]Vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}},
				},
				Sphere{C0: Vec3{0.3, 0.8, 0}, R0: 0.3},
				Capsule{A: Vec3{-1, 1, -1}, B: Vec3{1, 1.5, 1}, R0: 0.2},
				Tube{A: Vec3{0, 3, 0}, B: Vec3{0, 0.5, 0}, R0: 1.5},
			},
			Bodies: []Body{
				{Pos: Vec3{0.0, 2.5, 0.0}, Vel: Vec3{0, 0, 0}},
				{Pos: Vec3{0.4, 2.6, -0.3}, Vel: Vec3{0.1, 0, 0.05}},
				{Pos: Vec3{-0.5, 2.4, 0.4}, Vel: Vec3{-0.05, 0, -0.1}},
				{Pos: Vec3{0.8, 2.7, 0.1}, Vel: Vec3{0, 0.1, 0}},
			},
		}
	}

	withBroadphase := build()
	bruteForce := build()

	// 60 steps of 1/60 s — enough for bodies to land, roll, and bounce against
	// each collider type at least once, exercising the broadphase in regimes
	// where it culls heavily and regimes where it culls nothing.
	const dt = 1.0 / 60.0
	for s := 0; s < 60; s++ {
		withBroadphase.Step(dt)
		bruteForceStep(bruteForce, dt)
	}

	for i := range withBroadphase.Bodies {
		bp := withBroadphase.Bodies[i]
		bf := bruteForce.Bodies[i]
		if bp.Pos != bf.Pos || bp.Vel != bf.Vel {
			t.Fatalf("body %d diverged after 60 steps\n"+
				"  broadphase: Pos=%+v Vel=%+v\n"+
				"  bruteforce: Pos=%+v Vel=%+v\n"+
				"  delta Pos:  %+v", i, bp.Pos, bp.Vel, bf.Pos, bf.Vel, bp.Pos.Sub(bf.Pos))
		}
	}
}

// bruteForceStep is a copy of World.Step that skips the broadphase precompute
// and runs the original O(B*C) inner loop directly. Used by
// TestStepIsBitIdenticalToBruteForce as the bit-identity reference.
func bruteForceStep(w *World, dt float64) {
	sub := w.SubSteps
	if sub <= 0 {
		sub = 4
	}
	h := dt / float64(sub)
	base := w.Time
	for s := 0; s < sub; s++ {
		w.integrate(h)
		w.resolveStaticBruteForce()
		w.advanceDynamics(h)
		w.resolveDynamic(base + float64(s)*h)
		w.resolvePairs()
	}
	w.Time = base + dt
}

// resolveStaticBruteForce is the pre-#143 implementation kept for the
// bit-identity test. It is intentionally NOT exported and not used in
// production code — its existence is the bug-bait that proves the new
// broadphase path matches it exactly.
func (w *World) resolveStaticBruteForce() {
	for i := range w.Bodies {
		for _, col := range w.Colliders {
			n, depth, hit := col.Contact(w.Bodies[i].Pos, w.Radius)
			if !hit {
				continue
			}
			w.Bodies[i].Pos = w.Bodies[i].Pos.Add(n.Scale(depth))
			vn := w.Bodies[i].Vel.Dot(n)
			if vn < 0 {
				w.Bodies[i].Vel = w.Bodies[i].Vel.Sub(n.Scale(vn * (1 + w.Restitution)))
				tangent := w.Bodies[i].Vel.Sub(n.Scale(w.Bodies[i].Vel.Dot(n)))
				w.Bodies[i].Vel = w.Bodies[i].Vel.Sub(tangent.Scale(w.Friction))
			}
		}
	}
}
