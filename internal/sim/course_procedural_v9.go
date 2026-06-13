package sim

// course_procedural_v9.go assembles vertical@v9: identical track geometry,
// spawns, and physics to v8, with every PopBarrier dropped from the dynamic
// collider set.
//
// SP9 #127 (Vlad msg 1350, 2026-05-25) — «убери выскакивающие стены (они
// сейчас не видны и шары как будто упираются в воздух)». Root cause: the
// renderer in web/src/race/Race3D.tsx hides PopBarrier meshes whenever they
// are retracted (`h.mesh.visible = s.active`), but the physics in
// internal/sim/simulate3d.go still treats the barrier as solid for the
// fraction of its cycle when `up(t) == true`. The renderer also samples
// `active` discretely between physics frames in playback.ts, so even when a
// barrier briefly rises it can stay invisible client-side while reflecting a
// marble. From the viewer's seat the marble appears to bounce off empty air
// at random — Vlad's «упираются в воздух».
//
// v9 fixes it by stripping PopBarriers entirely. The barrier `g.barrier()`
// arm in course_procedural.go still runs (so the RNG flow, and therefore the
// rest of the procedurally-generated geometry, stays bit-identical to v8
// for the same seed), but its only effect was the floor section + the
// PopBarrier dynamics. The floor stays — it's added through
// `g.b.addFloorOver` before the dynamic — so a v9 course has the SAME tube
// geometry as v8 with no invisible pop-up walls in the middle of barrier
// sections. Marbles flow over the floor without the pop-up deflection that
// generated the visual bug.
//
// Removing the dynamics changes physics outcomes (a marble that previously
// bounced off an up barrier now coasts straight through that air column), so
// v9 is registered separately with its own golden — v8's already-settled
// rounds keep their byte-for-byte reproduction from the revealed seed +
// commit. CatchupGain, MinRollSpeed, RecoveryTimeS, Spawns, RandomizeSpawns,
// Gates, Centerline, and every non-PopBarrier collider are inherited
// unchanged from verticalV8.

func init() { proceduralBuilders["vertical@v9"] = verticalV9 }

// verticalV9 builds the v8 course and strips PopBarriers from its dynamic
// collider list. Order of the remaining dynamics is preserved so any code
// that indexes into Dynamics by registration order keeps the same
// non-barrier sequence.
func verticalV9(n int, rng *RNG) Course {
	c := verticalV8(n, rng)
	c.Dynamics = stripPopBarriers(c.Dynamics)
	return c
}

// stripPopBarriers returns the input dynamics with any PopBarrier entries
// dropped. Allocates a fresh slice so the v8 cache (if any) is not aliased
// or mutated.
func stripPopBarriers(in []DynamicCollider) []DynamicCollider {
	out := make([]DynamicCollider, 0, len(in))
	for _, d := range in {
		if _, ok := d.(PopBarrier); ok {
			continue
		}
		out = append(out, d)
	}
	return out
}
