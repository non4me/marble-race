package sim

// course_procedural_v6.go assembles vertical@v6: the SAME tubed, action-weighted
// layout as v5, plus a trailer catch-up — once the podium (top 3) is decided, the
// still-racing marbles' minimum-roll-speed floor is lifted so they hurry to the
// line instead of dawdling (SP9 #38 — Vlad: "после того как определилась тройка
// лидеров ускоряй остальные шары; они часто по прежнему плетутся еле еле").
//
// Why a new version (not a v5 tweak): the catch-up changes finish/checkpoints for
// the back of the field, and v5's archived, already-settled rounds must stay
// reproducible from their revealed seed + commit. So v6 is registered separately
// with its own golden, and v5 is left byte-for-byte untouched.
//
// What changes vs v5:
//   - CatchupGain=pV6CatchupGain: from the step AFTER the 3rd marble finishes,
//     each still-racing marble's MinRollSpeed floor is multiplied by
//     (1+pV6CatchupGain). The leaders' trajectory (and every frame up to their
//     finish) is identical to v5 — the boost arms only after the podium is set —
//     so it compresses the dawdling TAIL, not the head of the race. It rides on
//     the existing MinRollSpeed top-up (along-tangent only, no lateral/normal
//     kick) and uses only + - * /, so native stays bit-identical to the wasm
//     verifier (provably-fair). See simulate3d.go for the application.
//
// Everything else (geometry, tube, palette, seesaws, funnels, spawns, radius,
// node count, MinRollSpeed) is inherited from verticalV5, so v6's containment /
// well-formed / fairness properties match v5's; only the post-podium tail pace
// differs. The duration band is held by the 120-seed sweep in the v6 test (the
// catch-up shortens slow stragglers, lowering the band's top while the fast,
// bunched seeds — which set the ≥60 s floor — barely change).

func init() { proceduralBuilders["vertical@v6"] = verticalV6 }

// pV6CatchupGain sets the post-podium FLAT down-course floor for trailers as a
// fraction of MinRollSpeed (see simulate3d.go): once the podium is set, a still-
// racing marble's down-course speed is floored at max(MinRollSpeed·sinθ,
// CatchupGain·MinRollSpeed). The flat term lifts dawdlers on the shallow/flat
// stretches (where sinθ≈0) without over-speeding them on steep drops.
//
// Value = 1.0, chosen from the 120-seed sweep (catchup_sweep_test.go): it shortens
// 115/120 seeds, saves ~6.3 s on average off the dawdling tail, NEVER reshuffles the
// podium (podiumBreaks=0, because the boost only arms after the top 3 finish), and at
// worst lengthens a seed by 1.2 s. Vlad explicitly prioritised "сильно отстающие не
// тянули время окончания забега" over the soft 60 s floor (2026-05-23): the boost
// pulls the fast end down to ~56 s, just under the frozen-v5 fast-seed minimum
// (~58 s under the FMA-suppressed build), which is the accepted trade.
const pV6CatchupGain = 1.0

// verticalV6 builds the v5 course and arms the trailer catch-up.
func verticalV6(n int, rng *RNG) Course {
	c := verticalV5(n, rng)
	c.CatchupGain = pV6CatchupGain
	return c
}
