package sim

// course_procedural_v8.go assembles vertical@v8: identical track geometry,
// physics, and catch-up to v7, with one fairness fix on the starting grid.
//
// SP9 #102 (Vlad msg 1256, 2026-05-24) — «крайний левый шар всегда
// задерживается на старте». Root cause: openingSpawnsCfg laid out the spawn
// row as
//
//   spawns[i] = start + dir0·(i·stagger) + r0·(side(i))
//
// so the lateral slot index i was hard-coupled to the along-track offset.
// Slot 0 (lateral leftmost) always sat at along=0; slot N-1 (lateral
// rightmost) always sat at along=(N-1)·stagger ≈ 6.3u AHEAD on the descent
// for v4..v7 (pV4SpawnStagger=0.9, N=8). RandomizeSpawns shuffled WHICH
// marble landed in slot i, but the slot itself was permanently disadvantaged
// — every race began with the leftmost marble ~6u behind the rightmost on
// the slope, before any physics ran. Vlad sees this consistently because
// it is the same lateral-position bias every time, independent of marble
// colour.
//
// v8 fixes it by independently permuting the along-offset assignment. The
// lateral row stays evenly spread (unchanged: same lateral_pitch as v4..v7);
// the (n-1)·stagger along-offsets are still drawn from the same set so the
// queue depth is identical; but a Fisher-Yates shuffle (seeded by the same
// RNG that draws the rest of the procedural course) decides which lateral
// slot gets which along-offset. Over many races every lateral slot sees
// every along-offset 1/n of the time — no slot is structurally ahead or
// behind. The total queue depth (max - min along-offset) and the marble-
// to-marble minimum distance both match v7's, so the collision-free
// starting grid is preserved.
//
// Everything else is forwarded from verticalV7: the v6 geometry, v7's
// doubled MinRollSpeed, v7's soft recovery ramp, v6's CatchupGain, v3's
// procedural funnel + seesaw + node layout, the r=0.8 ball, the gates,
// RandomizeSpawns. v8 is registered separately with its own golden — v7's
// already-settled rounds keep their byte-for-byte reproduction.

func init() { proceduralBuilders["vertical@v8"] = verticalV8 }

// verticalV8 builds the v7 course, then replaces its biased monotonic
// along-stagger with a seed-permuted one. The replacement reuses the SAME
// stagger magnitude (pV4SpawnStagger) and lateral spread (pV4SpawnSpread),
// so v8's spawn grid is the same shape as v7's — just with the lateral⊥along
// coupling broken.
//
// The N-1 Fisher-Yates draws happen AFTER verticalV7 returns and BEFORE
// simulateCourseRun consumes RNG for RandomizeSpawns + jitter, so the
// per-marble draws downstream all shift by the same constant offset. v8's
// golden is therefore independent of v7's even for the same seed; this is
// intentional — v8 is a new authoritative course.
func verticalV8(n int, rng *RNG) Course {
	c := verticalV7(n, rng)
	c.Spawns = symStaggerSpawns(n, pV4SpawnSpread, pV4SpawnStagger, rng)
	return c
}

// symStaggerSpawns lays out the same lateral row as openingSpawnsCfg but
// assigns the along-offset via a seed-derived permutation, so no lateral
// slot is consistently ahead/behind. Frame, anchor, and lift match
// openingSpawnsCfg so the starting Y/Z context is identical.
func symStaggerSpawns(n int, spread, stagger float64, rng *RNG) []Vec3 {
	start := Vec3{0, pTop, 0}
	dir0 := Vec3{0, -pDropSlope, 1}.Normalize()
	r0, up0 := frame(dir0)

	// Build the canonical along-offset multiset {0, 1, ..., n-1} and shuffle
	// it with Fisher-Yates using rng.Float64() — same op-set the rest of the
	// sim uses (native==wasm). Result: permAlong[i] is the along-rank of
	// lateral slot i, drawn from a uniform distribution over permutations of
	// 0..n-1.
	permAlong := make([]int, n)
	for i := range permAlong {
		permAlong[i] = i
	}
	for i := n - 1; i >= 1; i-- {
		j := int(rng.Float64() * float64(i+1))
		if j > i {
			j = i // guard the rng.Float64()==1.0 edge so the swap stays in range
		}
		permAlong[i], permAlong[j] = permAlong[j], permAlong[i]
	}

	spawns := make([]Vec3, n)
	for i := 0; i < n; i++ {
		var side float64
		if n > 1 {
			side = (float64(i)/float64(n-1) - 0.5) * spread
		}
		along := float64(permAlong[i]) * stagger
		spawns[i] = start.
			Add(dir0.Scale(along)).
			Add(r0.Scale(side)).
			Add(up0.Scale(0.6))
	}
	return spawns
}
