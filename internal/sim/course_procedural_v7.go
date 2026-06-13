package sim

// course_procedural_v7.go assembles vertical@v7: the SAME tubed, action-weighted
// layout as v6, plus a stronger AND softer minimum-roll-speed mechanic.
//
//   - vMin DOUBLED. v5/v6's pV5MinRoll = 5.0 (so vMin = 5·sinθ along-tangent)
//     allowed marbles to crawl at ~0.5–4 m/s on the gentle stretches; Vlad
//     msg 1088: "минимальную скорость нужно повысить в двое". v7 sets the
//     coefficient to pV7MinRoll = 10.0, so vMin = 10·sinθ — a marble's
//     steady-state pace on every slope is doubled.
//
//   - HARD CLAMP → SOFT RECOVERY. v5/v6 used a per-tick `if vAlong < vMin
//     { vAlong = vMin }` instant top-up; after a collision a marble jumped
//     straight back to vMin in one frame, which read on the screen as
//     "marble is glued to a floor speed, you can't see it slow down at all".
//     Vlad asked (same msg): "если шар … замедлился любым способом, то после
//     окончания воздействия на него он должен плавно восстанавливать
//     скорость до минимальной в течении двух секунд". v7 sets
//     RecoveryTimeS = pV7RecoveryS = 2.0, so the floor mechanic in
//     simulate3d.go ramps the effective floor LINEARLY from the post-impact
//     vAlong back up to vMin over 2 seconds; the next impact arms a fresh
//     2-second ramp from the new lower vAlong. Marble visibly bounces off
//     obstacles, slows down, then accelerates back up to pace.
//
// Both knobs are authoritative physics (they change Finish/Checkpoints), so
// v7 is registered separately with its own golden — v6's already-settled
// rounds keep their byte-for-byte reproduction from their revealed seed +
// commit. Everything else (geometry, tube, palette, seesaws, funnels,
// spawns, randomized starts, node count, catch-up — v7 inherits CatchupGain
// from v6 too) is reused, so v7 keeps v6's containment / well-formed /
// fairness guarantees. The catch-up flat floor is also doubled as a side
// effect of the higher MinRollSpeed (v6: 5·1.0 = 5 m/s; v7: 10·1.0 = 10
// m/s), which both squeezes the tail harder AND interacts with the soft
// recovery so a trailer kicked by another marble takes a couple of seconds
// to climb back to the boosted pace.

func init() { proceduralBuilders["vertical@v7"] = verticalV7 }

const (
	// pV7MinRoll doubles v5/v6's along-tangent floor coefficient (was 5.0).
	// vMin = pV7MinRoll · max(0, -tan.Y) per tick.
	pV7MinRoll = 10.0
	// pV7RecoveryS is the linear-ramp duration for the soft-recovery floor.
	// 2.0 seconds per Vlad msg 1088 ("в течении двух секунд").
	pV7RecoveryS = 2.0
)

// verticalV7 builds the v6 course and arms BOTH the doubled MinRollSpeed AND
// the soft-recovery mechanic. CatchupGain stays at pV6CatchupGain (inherited
// from verticalV6) — only the floor coefficient and recovery shape change.
func verticalV7(n int, rng *RNG) Course {
	c := verticalV6(n, rng)
	c.MinRollSpeed = pV7MinRoll
	c.RecoveryTimeS = pV7RecoveryS
	return c
}
