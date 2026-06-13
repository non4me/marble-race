package sim

// course_procedural_v5.go assembles vertical@v5: the SAME tubed, action-weighted
// layout as v4, plus a minimum down-course speed so marbles never crawl on the
// gentle finish basin (SP8 #3 — Vlad: "введи минимальную скорость … под актуальным
// углом спуска; шары катаются очень медленно в конце забега").
//
// Why a new version (not a v4 tweak): the speed floor changes finish/checkpoints,
// and v4's archived, already-settled rounds must stay reproducible from their
// revealed seed + commit. So v5 is registered separately with its own golden.
//
// What changes vs v4:
//   - MinRollSpeed=pV5MinRoll: each still-racing marble's along-tangent speed is
//     topped up to pV5MinRoll·max(0,-tan.Y) (the local descent sinθ) every step —
//     a marble never rolls slower than ≈ its free-roll pace on the actual slope.
//     The floor is LINEAR in sinθ because the contact friction is linear damping
//     (terminal speed ∝ sinθ). It uses only + - * /, so native stays bit-identical
//     to the wasm verifier (provably-fair). See simulate3d.go for the application.
//   - pV5Nodes=23 (v4 used 20): the floor speeds the field up, so the middle run is
//     lengthened to keep the user's hard "≥60 s every race" floor. Locked by a
//     120-seed sweep at MinRollSpeed=5: nodes 23 gives duration ∈ [62.8, 98.2] s
//     (min/max), 0/120 under 60 s and 0/120 past the 115 s guard, with 0 % basin
//     crawl (floor binds ~2.5 % of marble-steps — a true anti-crawl, not a global
//     accelerator). nodes 24 dipped one seed to 58.6 s; nodes 25 only lengthened
//     the band with no min gain — so 23 has the best margins on both ends.
//
// Everything else (geometry, tube, palette, seesaws, funnels, spawns, radius) is
// inherited from verticalV4n, so v5's containment/well-formed properties are the
// same as v4's; only the physics floor and node count differ.

func init() { proceduralBuilders["vertical@v5"] = verticalV5 }

const (
	pV5Nodes   = 23  // middle-run nodes (v4=20); +3 restores the ≥60s floor under the speed floor
	pV5MinRoll = 5.0 // along-tangent speed floor coefficient: vMin = pV5MinRoll * sinθ
)

// verticalV5 builds the v4 course at pV5Nodes and arms the minimum roll speed.
func verticalV5(n int, rng *RNG) Course {
	c := verticalV4n(n, pV5Nodes, rng)
	c.MinRollSpeed = pV5MinRoll
	return c
}
