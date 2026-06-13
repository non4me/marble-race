package sim

import "testing"

// BenchmarkResolveStatic measures the per-Step cost of the static-collider pass
// on a course-shaped workload: 8 marbles against 200 colliders of mixed types.
// The brute-force variant runs Contact 1600 times per substep; the broadphase
// variant runs ~k×8 cheap AABB compares and only invokes Contact for the
// handful that actually overlap. Bit-identity is asserted separately by
// TestStepIsBitIdenticalToBruteForce — this benchmark only measures speed.
//
// Run: make bench BENCH=BenchmarkResolveStatic
func benchWorld() *World {
	// 200 colliders arranged as a 10×20 grid of small box bumpers in a band
	// well below the marbles, plus a ground plane. Most bumpers are far from
	// any marble, so the broadphase cull skips Contact on ~95% of them every
	// substep — exactly the load pattern of a real vertical course (a long
	// drop with localized obstacle clusters).
	cols := []Collider{Plane{N: Vec3{0, 1, 0}, D: 0}}
	for gx := 0; gx < 10; gx++ {
		for gz := 0; gz < 20; gz++ {
			cx := float64(gx)*2.0 - 9.0
			cz := float64(gz)*2.0 - 19.0
			cols = append(cols, Box{
				Center: Vec3{cx, -10, cz},
				Half:   Vec3{0.3, 0.3, 0.3},
				Axes:   [3]Vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}},
			})
		}
	}
	bodies := make([]Body, 8)
	for i := range bodies {
		bodies[i].Pos = Vec3{float64(i)*0.5 - 2, 5, 0}
	}
	return &World{
		Gravity:     Vec3{0, -9.81, 0},
		Radius:      0.45,
		Restitution: 0.2,
		Friction:    0.05,
		SubSteps:    4,
		Colliders:   cols,
		Bodies:      bodies,
	}
}

func BenchmarkResolveStaticBroadphase(b *testing.B) {
	w := benchWorld()
	bounds := w.staticBounds()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		w.resolveStatic(bounds)
	}
}

func BenchmarkResolveStaticBruteForce(b *testing.B) {
	w := benchWorld()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		w.resolveStaticBruteForce()
	}
}
