package sim

import "testing"

// vertical@v2 is the long-form course (~60-70 s natural descent) that powers the
// minute-plus race. It must hold the same race-quality invariants as v1, just in
// a longer duration band:
//   - the field actually finishes (no stall traps; the guard rarely trips),
//   - the descent lasts a watchable minute-plus but never approaches the guard,
//   - the early leader does not always win (the nine tiers of obstacles matter).
func TestVerticalV2FairnessAndDrama(t *testing.T) {
	const (
		nSeeds   = 40
		nMarbles = 8
		guardT   = 115.0 // below the 120 s SimulateCourse guard => finished naturally
		minT     = 65.0
		maxT     = 100.0
	)
	desc := RaceDescriptor{
		TrackID:      "vertical",
		TrackVersion: "v2",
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
