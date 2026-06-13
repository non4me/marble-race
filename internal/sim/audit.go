package sim

import (
	"fmt"

	"github.com/vt/marble-race-betting/internal/domain"
)

// SP9 #96 (Vlad msg 1224 + 1260+1261, ball-tunneling screenshot, commit
// truncated `ef93b13e59732…`): a screenshot showed ball #4 fallen through the
// track surface with the leader-cam stuck inside it. SP9 #103 then persisted
// seed+commit per round so any future complaint can be reproduced
// byte-for-byte. This file is the second half of that loop: a post-simulation
// CONTAINMENT AUDIT that walks the same Timeline the client renders and flags
// any frame where a marble strays farther from the centerline than the bore
// allows — turning "I saw a ball tunnel" into a structured log line paired
// with the persisted seed, ready for `cmd/mr-replay` post-mortem.
//
// It is pure: no Body/Vel mutation, no RNG draws beyond rebuilding the course
// geometry (the same draws SimulateCourse already performed during the run).
// The WASM verifier produces a byte-identical Outcome regardless of whether
// this audit runs. The threshold matches the test suite's existing
// `boreMaxLateral + 1.0` slack, so a green production audit means the same
// invariant the TestVerticalV{4..9}Contained suite enforces on 40-seed
// sweeps holds for the actual seed that ran in production.

// boreMaxLateral is the farthest a marble centre can sit from the centerline.
// Since msg 1700 every track segment shares pWidth, but this audit keeps the
// older pTurnWidth-based slack as a permissive upper bound: a marble that
// ever exceeds pTurnWidth/2 + margin + marble radius by more than the slack
// has definitely escaped the tube. Tightening to pWidth/2 would also work
// (the actual containment is narrower now) but would risk false-flagging
// physics overshoots that the tube still corrects within a step or two.
const boreMaxLateral = pTurnWidth*0.5 + pV4TubeMargin + pV4Radius

// boreAuditSlack matches the per-version Contained-test slack (1.0): tubes
// allow tiny lateral overshoot under impulse before the wall pushes back; a
// real escape is many units out. Identical to the constant inlined in
// TestVerticalV{4..9}Contained so production warnings and CI failures speak
// the same language.
const boreAuditSlack = 1.0

// nearestCenterlineDist returns the distance from p to the centerline polyline
// (nearest point on any segment), the true lateral measure of "how far off
// track". Production helper so AuditOutcomeContainment can call it; the
// procedural-vN containment tests still read it from here.
func nearestCenterlineDist(cl Centerline, p Vec3) float64 {
	if len(cl.pts) == 0 {
		return 0
	}
	best := p.Sub(cl.pts[0]).Len()
	for i := 1; i < len(cl.pts); i++ {
		d := p.Sub(closestOnSegment(p, cl.pts[i-1], cl.pts[i])).Len()
		if d < best {
			best = d
		}
	}
	return best
}

// Escape is one marble-frame sample that strayed farther from the bore
// centerline than the audit allows. Frame is the 0-based index into
// outcome.Timeline (so the caller can `outcome.Timeline[Frame]` to inspect
// neighbours); T is the virtual-seconds timestamp on that frame. Marble is
// the 0-based index into Frame.Points (which is the position of MarbleID
// Marble+1 — the same convention used by the rest of the package). Dist is
// the measured lateral excursion; Threshold is the bore allowance the
// excursion exceeded (boreMaxLateral + boreAuditSlack).
type Escape struct {
	Frame     int        `json:"frame"`
	T         float64    `json:"t"`
	Marble    int        `json:"marble"`
	Dist      float64    `json:"dist"`
	Threshold float64    `json:"threshold"`
	Pos       [3]float64 `json:"pos"`
}

// boreThresholdFor returns the lateral-excursion limit for the named track.
// vertical@v4..v9 share the same bored-tube envelope (boreMaxLateral +
// boreAuditSlack). Older tracks (1D oval, test fixture, vertical@v1/v2 wall-
// less straights, the v3 prototype) have no enforceable bore — the audit
// skips them by reporting ok=false. Centralised so a new procedural version
// can be opted in here in one place.
func boreThresholdFor(trackID, version string) (float64, bool) {
	if trackID != "vertical" {
		return 0, false
	}
	switch version {
	case "v4", "v5", "v6", "v7", "v8", "v9":
		return boreMaxLateral + boreAuditSlack, true
	case "v10", "v11", "v12", "v13", "v14":
		// v10/v11/v12 prepend a widening horn whose widest extent is W=19 (bore
		// R=10.3, outpacing the standard boreMaxLateral=7.1). v10's stepped
		// hornStart and v11's smoothHornStart wrap each facet in a Tube of the
		// facet's local radius (max 10.3); v12 uses a SOLID-WALL horn (no
		// tube wrapper at all over the horn — two tilted Box walls + one wide
		// floor) but its outer wall still sits at lateral ±9.5 at the back,
		// so the same horn-aware envelope applies. v13 (flat spawn row) and v14
		// (+ connector obstacle) inherit v12's solid-wall horn verbatim, so the
		// same cap holds. We cap at the horn's
		// max outer-wall lateral (9.5) + tube margin (0.8) ≈ 10.3, plus the
		// same audit slack used for v4..v9.
		return 10.3 + boreAuditSlack, true
	}
	return 0, false
}

// AuditOutcomeContainment re-derives the course from desc+seed (identical to
// what SimulateCourse built during the live run, since the procedural draws
// come first on the RNG stream and are deterministic) and walks every marble
// of every Frame in outcome.Timeline looking for samples beyond the bore's
// lateral threshold. Returns one Escape per offending sample, in
// (frame, marble) order — empty slice means the run stayed contained.
//
// Returns (nil, nil) when the track has no enforceable bore (legacy tracks,
// 1D oval, unknown course) — there is nothing to audit and that is NOT an
// error. Returns ([]Escape{...}, nil) for tracks with a bore even when
// nothing escaped (empty slice).
//
// Returns (nil, err) only on a real failure to rebuild the course
// (unknown track id, malformed centerline). Callers should treat that as a
// bug, not a containment fault.
//
// Safe to call from the orchestrator's settle path: O(frames × marbles ×
// centerline_segments). For vertical@v9 (~50 segments, ~1700 frames at 30 Hz
// over a 56 s run, 8 marbles) that is ~680k segment-distance evaluations —
// well under a millisecond on production hardware, negligible vs. the Monte
// Carlo pricing path the orchestrator already runs every round.
func AuditOutcomeContainment(desc RaceDescriptor, seed domain.Seed, outcome Outcome) ([]Escape, error) {
	threshold, ok := boreThresholdFor(desc.TrackID, desc.TrackVersion)
	if !ok {
		return nil, nil
	}
	course, err := buildCourse(desc, NewRNG(seed))
	if err != nil {
		return nil, fmt.Errorf("audit: rebuild course %s@%s: %w", desc.TrackID, desc.TrackVersion, err)
	}
	if len(course.Centerline.pts) < 2 {
		return nil, fmt.Errorf("audit: course %s@%s has degenerate centerline (%d points)", desc.TrackID, desc.TrackVersion, len(course.Centerline.pts))
	}
	var escapes []Escape
	for fi, f := range outcome.Timeline {
		for mi, pt := range f.Points {
			d := nearestCenterlineDist(course.Centerline, Vec3{pt[0], pt[1], pt[2]})
			if d > threshold {
				escapes = append(escapes, Escape{
					Frame:     fi,
					T:         f.T,
					Marble:    mi,
					Dist:      d,
					Threshold: threshold,
					Pos:       pt,
				})
			}
		}
	}
	return escapes, nil
}
