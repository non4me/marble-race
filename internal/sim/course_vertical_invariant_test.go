package sim

import (
	"fmt"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

// verticalSeeds returns count distinct, deterministic seeds for property tests.
func verticalSeeds(count int) []domain.Seed {
	seeds := make([]domain.Seed, 0, count)
	for i := 0; i < count; i++ {
		// Spread entropy across the whole 32-byte width so ChaCha20 keying
		// differs meaningfully between seeds.
		hex := fmt.Sprintf("%016x%016x%016x%016x",
			uint64(i)*0x9E3779B97F4A7C15+0x1234567,
			uint64(i)*0xC2B2AE3D27D4EB4F+0x89abcdef,
			uint64(i)*0x165667B19E3779F9+0xfeedface,
			uint64(i)*0x27D4EB2F165667C5+0x0badc0de)
		seed, err := domain.SeedFromHex(hex)
		if err != nil {
			panic(err)
		}
		seeds = append(seeds, seed)
	}
	return seeds
}

// equalForms returns n marbles with identical (zero) form so the fairness tests
// isolate geometry- and seed-driven drama, not the public form bias.
func equalForms(n int) []int { return make([]int, n) }

// vertical@v1 must be a real race, not a degenerate trap or a drag strip:
//   - the field actually finishes (the guard rarely trips),
//   - the race lasts a watchable but not tedious span,
//   - the early leader does not always win (the obstacles matter).
func TestVerticalV1FairnessAndDrama(t *testing.T) {
	const (
		nSeeds   = 40
		nMarbles = 8
		guardT   = 29.0 // below the 30s SimulateCourse guard => finished naturally
		minT     = 6.0
		maxT     = 25.0
	)
	desc := RaceDescriptor{
		TrackID:      "vertical",
		TrackVersion: "v1",
		MarbleCount:  nMarbles,
		Forms:        equalForms(nMarbles),
	}

	completed := 0
	leadChanges := 0
	minSeen, maxSeen := 1e9, -1e9

	for _, seed := range verticalSeeds(nSeeds) {
		out, err := SimulateCourse(desc, seed)
		if err != nil {
			t.Fatalf("SimulateCourse: %v", err)
		}
		if len(out.Timeline) == 0 {
			t.Fatal("empty timeline")
		}
		lastT := out.Timeline[len(out.Timeline)-1].T
		if lastT < minSeen {
			minSeen = lastT
		}
		if lastT > maxSeen {
			maxSeen = lastT
		}
		if lastT < guardT {
			completed++
		}
		// Finish[0] is the winner; Checkpoints[0][0] led at the first gate.
		if out.Finish[0] != out.Checkpoints[0][0] {
			leadChanges++
		}
	}

	if completed < 36 { // >= 90% of 40
		t.Errorf("only %d/%d seeds completed before the guard; geometry traps marbles", completed, nSeeds)
	}
	if minSeen < minT || maxSeen > maxT {
		t.Errorf("duration band [%.1f, %.1f] outside watchable [%.1f, %.1f]", minSeen, maxSeen, minT, maxT)
	}
	if leadChanges < 3 {
		t.Errorf("only %d/%d seeds had a lead change (early leader != winner); course is a drag race", leadChanges, nSeeds)
	}
	t.Logf("completed=%d/%d leadChanges=%d duration=[%.2f, %.2f]s", completed, nSeeds, leadChanges, minSeen, maxSeen)
}
