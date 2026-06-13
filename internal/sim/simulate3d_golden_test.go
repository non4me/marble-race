package sim

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

// fmaProduct returns a*b+c in a function the compiler cannot constant-fold
// across the call boundary. //go:noinline keeps the fusion decision local.
//
//go:noinline
func fmaProduct(a, b, c float64) float64 { return a*b + c }

// fmaActive reports whether the compiler emitted a fused-multiply-add
// (single rounding) for `a*b + c` patterns in this build. Trick: pick a, b
// whose product is not exactly representable (1.1 in binary loses precision),
// take c = -(a*b), then evaluate a*b + c. Without FMA: round(a*b) - round(a*b) =
// 0. With FMA: round(a*b + c) = round(round-off-error-of(a*b)) which is the
// nonzero ULP-scale residual. The minus is its own expression, so the
// compiler cannot fold the c-computation into the same fma op.
func fmaActive() bool {
	a, b := 1.1, 1.1
	c := -(a * b)
	return fmaProduct(a, b, c) != 0
}

// TestMain refuses to run if the build emits FMA. The committed goldens —
// and the production marbled binary, and the wasm verifier — are all
// FMA-suppressed (Makefile NOFMA / Dockerfile fmahash=all-ones). A
// non-NOFMA `go test` drifts ~1 ULP per `a*b+c`, which on v4+ tracks is
// enough to flip checkpoint orderings: any -update would write goldens that
// match neither the prod server nor the wasm verifier (SP9 #135 root cause).
// Use `make test` / `make golden` / `make wasm-verify` — they pin the flag.
func TestMain(m *testing.M) {
	if fmaActive() {
		fmt.Fprintln(os.Stderr,
			"FATAL: internal/sim tests compiled WITHOUT NOFMA — refuse to run.\n"+
				"  Reason: `a*b+c` patterns fuse to one rounding under FMA, drifting\n"+
				"  the simulator by ~1 ULP per op vs the wasm verifier (no FMA in wasm).\n"+
				"  Use `make test`, `make golden`, or `make wasm-verify` — they pass\n"+
				"  -gcflags=all=-d=fmahash=…1s which suppresses FMA emission, keeping\n"+
				"  native bit-identical to wasm (the provably-fair gate).")
		os.Exit(2)
	}
	os.Exit(m.Run())
}

// golden3DSeeds are fixed seeds whose 3D-course outcomes must never drift. A
// change that alters any of these is a determinism break requiring a
// track_version bump — not a silent -update. The same JSON is the reference the
// native-vs-wasm script (scripts/verify-wasm-determinism.sh) checks against.
var golden3DSeeds = []string{
	"0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210",
	"00000000000000000000000000000000000000000000000000000000cafebabe",
	"ffffffffffffffffffffffffffffffffffffffffffffffffffffffff0000beef",
}

// golden3DCourse pins one course to a golden file. The descriptors here must
// stay byte-identical to the DESCRIPTORS table in scripts/wasm-verify.mjs so the
// native and wasm checks compare the same race.
type golden3DCourse struct {
	file string // testdata basename (no extension)
	desc RaceDescriptor
}

func golden3DCourses() []golden3DCourse {
	return []golden3DCourse{
		{
			file: "test_v1",
			desc: RaceDescriptor{
				TrackID:      "test",
				TrackVersion: "v1",
				MarbleCount:  8,
				Forms:        []int{2, -1, 0, 1, -2, 0, 2, -1},
			},
		},
		{
			file: "vertical_v1",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v1",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			file: "vertical_v2",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v2",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v3 is procedurally assembled from the seed; pinning these
			// fixed seeds locks the assembler's output, so any drift in the track
			// generator (not just the physics) is a determinism break.
			file: "vertical_v3",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v3",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v4 is the tubed, minute-plus track. Like v3 it is assembled
			// from the seed, so pinning these seeds locks the v4 generator (the new
			// tube colliders + longer node run) against any future drift.
			file: "vertical_v4",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v4",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v5 is v4's layout (at 23 nodes) plus the minimum roll-speed
			// floor (SP8 #3 anti-crawl). The floor is part of the authoritative
			// physics, so pinning these seeds locks both the assembler AND the floor
			// against drift — and confirms the floor stays bit-identical native↔wasm.
			file: "vertical_v5",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v5",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v6 is v5's layout + floor plus the SP9 #38 trailer catch-up
			// (CatchupGain): once 3 marbles finish, the still-racing field's speed
			// floor is lifted. The boost is authoritative physics, so pinning these
			// seeds locks the catch-up against drift and confirms it stays
			// bit-identical native↔wasm (it uses only + - * /).
			file: "vertical_v6",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v6",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v7 is v6's layout + catch-up plus the SP9 #58 doubled
			// MinRollSpeed (10·sinθ) and the 2-second soft-recovery ramp after
			// every collision (Vlad msg 1088). Both are authoritative physics:
			// the doubled floor reshapes steady-state pacing, and the ramp
			// reshapes the post-impact trajectory (a marble that bounced spends
			// 2 s climbing back to vMin instead of instantly snapping). Pinning
			// locks the new floor+recovery against drift and confirms they stay
			// bit-identical native↔wasm (linear ramp = + - * /).
			file: "vertical_v7",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v7",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v8 inherits all of v7's geometry, physics, and floor,
			// and adds the SP9 #102 starting-grid permutation (Vlad msg 1256)
			// — Fisher-Yates over the along-offsets so no lateral slot is
			// structurally first or last. Backfilled into the golden set with
			// SP9 #127 (2026-05-25) so v8 has the same byte-for-byte outcome
			// contract every other production course has.
			file: "vertical_v8",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v8",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v9 is v8 with every PopBarrier dynamic stripped (SP9
			// #127, Vlad msg 1350: «убери выскакивающие стены — шары как
			// будто упираются в воздух»). The renderer hid retracted barriers
			// while the physics still bounced marbles off them, producing
			// invisible-wall deflections. v9 removes the dynamic entirely so
			// marbles coast through that air column. Same geometry, spawns,
			// catch-up, floor as v8; only the Dynamics list shrinks.
			file: "vertical_v9",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v9",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v10 is v9 preceded by a deterministic horn-shape
			// widening at the very top of the course (SP9 #138, Vlad msgs
			// 1447–1452, 2026-05-25: «У всех шаров должны быть одинаковые
			// стартовые возможности; трек должен быть широким в начале и
			// плавно сужаться»). Six widening facets [19, 17, 15, 13, 11, 9]
			// at pDropSlope put every spawn slot inside the walls and bore
			// at t=0, fixing the lateral edge-kick that biased the ±6 slots
			// against the centred ones. hornStart is RNG-free, so the
			// downstream procedural sequence draws are identical to v9 for
			// the same seed; v10 differs only in the prepended geometry
			// and the consequent centerline + first-collider history. v9's
			// already-settled rounds keep their byte-for-byte reproduction
			// from their revealed seed + commit.
			file: "vertical_v10",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v10",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v11 is v10 with two changes (SP9 #140 + #141, Vlad
			// msgs 1463/1464, 2026-05-25):
			//
			//   «убери все препятствия с трека - вернемся к ним позже когда
			//    будут утверждены все шахматные фигуры и ты будет утвержден
			//    дизайн скамейки»
			//   «сужение должно быть ПЛАВНЫМ а не зубчатая стенка за которую
			//    сразу на старте ударяются и тормозят боковые шары»
			//
			// (1) smoothHornStart() replaces hornStart(): same end widths
			//     (19 → 9 over pFacet*6 along pDropSlope) but subdivided into
			//     pV11HornSegments (currently 15) micro-facets with linearly
			//     interpolated widths. Inner-wall step per seam is 5/N = 0.333u
			//     — well under marble radius pV4Radius=0.8 — so the marble
			//     surface stays in contact with BOTH facets across the seam
			//     (continuous roll, not v10's ~1u perpendicular slam that
			//     braked the outer-wall marbles). N=15 (not 40) keeps per-sim
			//     cost ~1.5× v10 instead of ~2.1× — resolveStatic has no
			//     broadphase, so each added collider is paid every substep.
			//
			// (2) Action palette is obstacle-free: only {turn, straight,
			//     funnel}. Bumpers, mines, barriers, platforms, and seesaws
			//     are all dropped. The pre-finish funnel and the finish basin
			//     stay (they're track shape, not obstacles).
			//
			// Both changes alter colliders and centerline, so every seed
			// produces different Finish/Checkpoint outcomes vs v10 — v11 gets
			// its own golden. v10's archived rounds keep replaying from their
			// seed + commit; nothing about this entry touches v10.
			//
			// When chess obstacles + bench scenery are individually approved,
			// they get introduced behind v12/v13/… — never by mutating v11.
			file: "vertical_v11",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v11",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v12 swaps v11's smoothHornStart (N=15 stepped micro-
			// facets) for solidHornStart: ONE wide floor box + TWO TILTED
			// wall boxes per side, NO tube wrapper over the horn span (SP9
			// #145, Vlad msg 1475, 2026-05-25 — top-down screenshot of v11
			// in production showed residual wall fins):
			//
			//   «зубцы остались. В чем проблема сделать одну сплошную стену
			//    под нужным углом?»
			//
			// Box collider's Axes field accepts any orthonormal basis, so a
			// single Box per wall is rotated by the horn's convergence angle
			// to form a perfectly smooth tilted plane on the marble's side
			// — zero seams, zero visible fins. Floor sits at the wider end's
			// width (19u) for the full horn length; its 5u protrusion past
			// each wall at the front is unreachable by marbles. Drop() and
			// everything after are byte-identical to v11.
			//
			// Collider count: horn 3 (v11: 60, v10: 24); per-sim Monte Carlo
			// cost drops ~0.6× vs v11. Centerline through the horn is now a
			// single straight segment (v11: 15 vertices) — the bore audit
			// and gate progress still evaluate against polylines.
			//
			// Same middle-run palette as v11 (obstacle-free turn/straight/
			// funnel), so the only change driving a NEW golden is the horn
			// geometry. v11's archived rounds keep replaying from their
			// seed+commit; nothing about this entry touches v11.
			//
			// Provably-fair contract: own golden, own determinism-script
			// row, own audit-threshold case (already 10.3+slack alongside
			// v10/v11 since the outer-wall lateral is unchanged at ±9.5).
			// Chess obstacles + bench scenery will land in v13/v14/… —
			// never by mutating v12.
			file: "vertical_v12",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v12",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v13 is v12 with a FLAT spawn row — all 8 marbles share
			// along = 0, so the lateral row sits in a single Z line on step 0
			// of the rendered horn staircase (Vlad msg 1835). Same colliders,
			// same gates, same physics knobs as v12; only the spawn positions
			// change. v12's archived rounds keep replaying from their
			// seed+commit; nothing about this entry touches v12.
			file: "vertical_v13",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v13",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v14 is v13 + the cross-track "connector" chess-piece
			// obstacle (Vlad msg 1994/1999): one guaranteed connector after the
			// opening drop, plus seed-placed ones in the middle. The connector
			// adds a dynamic collider and lengthens the action palette, so g.intn
			// draws shift and the finish/checkpoint history diverges from v13 —
			// hence its own golden. v13's archived rounds keep replaying from
			// their seed+commit; nothing here touches v13.
			file: "vertical_v14",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v14",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
		{
			// vertical_v15 is v14's exact layout + realistic-racing physics (Vlad
			// msgs 2329/2330/2331): a terminal-velocity Drag (pV15Drag) caps top
			// speed and a raised MinRollSpeed (pV15MinRoll) keeps the pack tight,
			// so the field runs as a dense group and the lead changes on obstacle
			// hits instead of a mid-track breakaway. Drag/floor change every
			// velocity → the finish/checkpoint history diverges from v14, hence
			// its own golden. v14's archived rounds keep replaying from their
			// seed+commit; nothing here touches v14.
			file: "vertical_v15",
			desc: RaceDescriptor{
				TrackID:      "vertical",
				TrackVersion: "v15",
				MarbleCount:  8,
				Forms:        []int{1, -1, 2, 0, -2, 1, 0, -1},
			},
		},
	}
}

type golden3DEntry struct {
	Seed        string              `json:"seed"`
	Finish      []domain.MarbleID   `json:"finish"`
	Checkpoints [][]domain.MarbleID `json:"checkpoints"`
}

func TestGolden3DOutcome(t *testing.T) {
	for _, c := range golden3DCourses() {
		c := c
		t.Run(c.file, func(t *testing.T) {
			entries := make([]golden3DEntry, 0, len(golden3DSeeds))
			for _, hex := range golden3DSeeds {
				seed, err := domain.SeedFromHex(hex)
				if err != nil {
					t.Fatalf("seed %s: %v", hex, err)
				}
				out, err := SimulateCourse(c.desc, seed)
				if err != nil {
					t.Fatalf("SimulateCourse %s: %v", hex, err)
				}
				entries = append(entries, golden3DEntry{Seed: hex, Finish: out.Finish, Checkpoints: out.Checkpoints})
			}
			got, err := json.MarshalIndent(entries, "", "  ")
			if err != nil {
				t.Fatalf("marshal: %v", err)
			}
			got = append(got, '\n')

			path := filepath.Join("testdata", "golden3d", c.file+".json")
			if *update {
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					t.Fatalf("mkdir: %v", err)
				}
				if err := os.WriteFile(path, got, 0o644); err != nil {
					t.Fatalf("write golden: %v", err)
				}
				t.Logf("updated golden %s", path)
				return
			}
			want, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("read golden (run with -update to create): %v", err)
			}
			if string(got) != string(want) {
				t.Fatalf("3D outcome drifted from golden %s.\n--- got ---\n%s\n--- want ---\n%s", c.file, got, want)
			}
		})
	}
}
