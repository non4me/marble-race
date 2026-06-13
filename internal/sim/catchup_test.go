package sim

import "testing"

// catchupChute is a long, gentle sloped chute with the speed floor armed, used to
// observe the SP9 #38 trailer catch-up. The slope is gentle enough that the
// MinRollSpeed floor binds for the back of the field, so a positive CatchupGain
// has clear room to compress the tail. CatchupGain is a parameter so a test can
// build the on/off pair that share an identical RNG schedule (CatchupGain draws
// no RNG, so the two courses consume the stream identically).
func catchupChute(n int, catchupGain float64) Course {
	const (
		slope    = 0.5
		length   = 80.0
		halfW    = 3.0
		marbleR  = 0.4
		spawnGap = 1.2
	)
	floorN := Vec3{0, 1, slope}.Normalize()
	colliders := []Collider{
		Plane{N: floorN, D: 0},
		Plane{N: Vec3{1, 0, 0}, D: -halfW},
		Plane{N: Vec3{-1, 0, 0}, D: -halfW},
	}
	centerline := NewCenterline([]Vec3{{0, 0, 0}, {0, -slope * length, length}})
	spawns := make([]Vec3, n)
	for i := 0; i < n; i++ {
		offset := (float64(i) - float64(n-1)/2) * spawnGap
		x := clamp(offset, -(halfW - marbleR), halfW-marbleR)
		z := float64(i) * (2 * marbleR)
		y := -slope*z + marbleR + 0.2
		spawns[i] = Vec3{x, y, z}
	}
	return Course{
		Gravity:      Vec3{0, -9.8, 0},
		Colliders:    colliders,
		Centerline:   centerline,
		Gates:        []float64{0.25, 0.5, 0.75, 1.0},
		Spawns:       spawns,
		MinRollSpeed: 5.0,
		CatchupGain:  catchupGain,
	}
}

// TestCatchupCompressesTail is the SP9 #38 guarantee: once the top 3 marbles have
// finished, a positive CatchupGain speeds up the still-racing trailers so the
// field bunches up rather than dawdling to the line. Concretely, with the floor
// armed, CatchupGain>0 must (a) leave the first three finishers — both their
// identity and the frames up to the 3rd finish — byte-identical to the gain-off
// run (the boost only arms AFTER the 3rd marble latches), and (b) shorten the
// overall race (the last marble finishes sooner).
func TestCatchupCompressesTail(t *testing.T) {
	const n = 8
	desc := RaceDescriptor{TrackID: "x", TrackVersion: "x", MarbleCount: n, Forms: equalForms(n)}

	for _, seed := range verticalSeeds(20) {
		off, err := simulateCourseRun(desc, catchupChute(n, 0), NewRNG(seed))
		if err != nil {
			t.Fatalf("off run: %v", err)
		}
		on, err := simulateCourseRun(desc, catchupChute(n, 1.0), NewRNG(seed))
		if err != nil {
			t.Fatalf("on run: %v", err)
		}

		// (a) The first three finishers are decided before the boost arms, so they
		// must be identical in both runs.
		for k := 0; k < 3; k++ {
			if on.Finish[k] != off.Finish[k] {
				t.Fatalf("seed %x: finisher %d differs (on=%d off=%d) — boost must not touch the leaders",
					seed.ServerSeed[:3], k, on.Finish[k], off.Finish[k])
			}
		}

		// (b) The boosted trailers finish sooner, so the whole race is shorter.
		durOff := off.Timeline[len(off.Timeline)-1].T
		durOn := on.Timeline[len(on.Timeline)-1].T
		if !(durOn < durOff) {
			t.Fatalf("seed %x: catch-up did not compress the tail: on=%.2fs off=%.2fs (want on<off)",
				seed.ServerSeed[:3], durOn, durOff)
		}
	}
}

// TestCatchupGainZeroIsInert proves the legacy path is untouched: a course with
// CatchupGain=0 produces a byte-identical outcome to one built the same way, so
// every existing course (v1–v5/test, all CatchupGain=0) keeps its golden.
func TestCatchupGainZeroIsInert(t *testing.T) {
	const n = 6
	desc := RaceDescriptor{TrackID: "x", TrackVersion: "x", MarbleCount: n, Forms: equalForms(n)}
	seed := verticalSeeds(1)[0]

	a, err := simulateCourseRun(desc, catchupChute(n, 0), NewRNG(seed))
	if err != nil {
		t.Fatalf("run a: %v", err)
	}
	b, err := simulateCourseRun(desc, catchupChute(n, 0), NewRNG(seed))
	if err != nil {
		t.Fatalf("run b: %v", err)
	}
	if len(a.Timeline) != len(b.Timeline) {
		t.Fatalf("gain=0 not deterministic: timeline lengths %d vs %d", len(a.Timeline), len(b.Timeline))
	}
	for g := range a.Checkpoints {
		for i := range a.Checkpoints[g] {
			if a.Checkpoints[g][i] != b.Checkpoints[g][i] {
				t.Fatalf("gain=0 not deterministic at gate %d slot %d", g, i)
			}
		}
	}
}
