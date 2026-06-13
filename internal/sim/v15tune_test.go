package sim

import (
	"fmt"
	"math/rand"
	"os"
	"sort"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

// TestV15Tune is a measurement harness (NOT an assertion) for the vertical@v15
// realism overhaul (Vlad msgs 2329/2330/2331): it sweeps the new per-course Drag
// (terminal velocity) and MinRollSpeed floor over v14's procedural layout across
// many seeds and prints bunching / lead-change / duration metrics, so the drag +
// floor can be chosen from measured before/after rather than guessed. Gated on
// MARBLE_TUNE=1 so it never runs in `make test` / CI (it's a tool, and it prints
// a lot). Run: MARBLE_TUNE=1 go test ./internal/sim/ -run TestV15Tune -v -count=1
func TestV15Tune(t *testing.T) {
	if os.Getenv("MARBLE_TUNE") != "1" {
		t.Skip("set MARBLE_TUNE=1 to run the v15 drag/floor tuning harness")
	}

	const (
		nSeeds  = 60
		marbles = 8
	)
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v14", MarbleCount: marbles}

	// Pre-generate (seed, forms) pairs ONCE so every candidate is measured on the
	// exact same races — only Drag/MinRollSpeed differ. Forms match production:
	// rand.IntN(5)-2 ∈ [-2,2] (orchestrator.DefaultDescriptor).
	type race struct {
		seed  domain.Seed
		forms []int
	}
	fr := rand.New(rand.NewSource(20260531))
	races := make([]race, nSeeds)
	for i := range races {
		s, err := domain.NewSeed()
		if err != nil {
			t.Fatal(err)
		}
		forms := make([]int, marbles)
		for k := range forms {
			forms[k] = fr.Intn(5) - 2
		}
		races[i] = race{seed: s, forms: forms}
	}

	type cand struct {
		drag    float64
		minRoll float64
	}
	cands := []cand{
		{0, pV7MinRoll},   // baseline = current v14
		{0.4, pV7MinRoll}, // drag sweep (floor unchanged)
		{0.7, pV7MinRoll},
		{1.0, pV7MinRoll},
		{1.4, pV7MinRoll},
		{0.7, 14}, // best-guess drag + raised floor
		{1.0, 14},
		{1.0, 16},
	}

	type agg struct {
		leadGapMid   float64 // (1st-2nd)/total when leader passes mid-track — runaway indicator
		maxLeadGap   float64 // max (1st-2nd)/total over the race
		packSpreadMid float64 // (1st-last)/total at mid-track
		leadChanges  float64
		durationS    float64
		maxSpeed     float64 // peak per-marble |Δprogress|/dt proxy via finish time
	}

	fmt.Printf("\n=== vertical@v15 drag/floor tuning — %d seeds, %d marbles ===\n", nSeeds, marbles)
	fmt.Printf("%-6s %-8s | %-10s %-10s %-11s %-7s %-8s\n",
		"drag", "minRoll", "leadGapMid", "maxLeadGap", "packSprdMid", "leadChg", "dur(s)")

	for _, c := range cands {
		var a agg
		for _, rc := range races {
			d := desc
			d.Forms = rc.forms
			rng := NewRNG(rc.seed)
			course, err := buildCourse(d, rng)
			if err != nil {
				t.Fatal(err)
			}
			course.Drag = c.drag
			course.MinRollSpeed = c.minRoll
			out, err := simulateCourseRun(d, course, rng)
			if err != nil {
				t.Fatal(err)
			}
			m := raceMetrics(out)
			a.leadGapMid += m.leadGapMid
			a.maxLeadGap += m.maxLeadGap
			a.packSpreadMid += m.packSpreadMid
			a.leadChanges += float64(m.leadChanges)
			a.durationS += m.durationS
		}
		inv := 1.0 / float64(nSeeds)
		fmt.Printf("%-6.2f %-8.0f | %-10.3f %-10.3f %-11.3f %-7.2f %-8.2f\n",
			c.drag, c.minRoll,
			a.leadGapMid*inv, a.maxLeadGap*inv, a.packSpreadMid*inv,
			a.leadChanges*inv, a.durationS*inv)
	}
	fmt.Println("Goal: lower leadGapMid/maxLeadGap/packSprdMid (denser pack, no runaway),")
	fmt.Println("      keep leadChg healthy (>=1), keep dur in a watchable band (~v14 baseline).")
}

type metrics struct {
	leadGapMid    float64
	maxLeadGap    float64
	packSpreadMid float64
	leadChanges   int
	durationS     float64
}

// raceMetrics derives bunching/intrigue/duration metrics from a finished race's
// timeline. Positions are normalised by the max progress any marble reached, so
// the gaps are fractions of the track regardless of the raw progress scale.
func raceMetrics(out Outcome) metrics {
	tl := out.Timeline
	if len(tl) == 0 {
		return metrics{}
	}
	total := 0.0
	for _, f := range tl {
		for _, p := range f.Positions {
			if p > total {
				total = p
			}
		}
	}
	if total <= 0 {
		total = 1
	}
	var m metrics
	m.leadChanges = CountLeadChanges(out)
	m.durationS = tl[len(tl)-1].T
	midDone := false
	for _, f := range tl {
		ps := append([]float64(nil), f.Positions...)
		sort.Sort(sort.Reverse(sort.Float64Slice(ps)))
		if len(ps) < 2 {
			continue
		}
		gap := (ps[0] - ps[1]) / total
		if gap > m.maxLeadGap {
			m.maxLeadGap = gap
		}
		if !midDone && ps[0] >= 0.5*total {
			m.leadGapMid = gap
			m.packSpreadMid = (ps[0] - ps[len(ps)-1]) / total
			midDone = true
		}
	}
	return m
}
