package sim

import (
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

// TestAuditOutcomeContainmentVerticalV9Clean covers the happy path: a real
// simulated v9 round must show ZERO escapes through the audit, since the
// vertical@v9 build is bored end-to-end and TestVerticalV9Contained already
// guarantees no marble drifts past boreMaxLateral + 1.0 over 40 seeds. If
// this regresses, either the audit or the bore guarantee broke.
func TestAuditOutcomeContainmentVerticalV9Clean(t *testing.T) {
	if testing.Short() {
		t.Skip("runs full SimulateCourse; skip under -short")
	}
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v9", MarbleCount: n, Forms: equalForms(n)}
	// One seed is enough for a smoke; the 40-seed sweep lives in
	// TestVerticalV9Contained and pays the per-seed Simulate cost there.
	seed := verticalSeeds(1)[0]
	out, err := SimulateCourse(desc, seed)
	if err != nil {
		t.Fatalf("SimulateCourse: %v", err)
	}
	escapes, err := AuditOutcomeContainment(desc, seed, out)
	if err != nil {
		t.Fatalf("AuditOutcomeContainment: %v", err)
	}
	if len(escapes) != 0 {
		t.Fatalf("v9 happy-path round produced %d escapes (want 0); first: %+v", len(escapes), escapes[0])
	}
}

// TestAuditOutcomeContainmentDetectsFabricatedEscape feeds the audit a real
// course's seed plus a synthetic Outcome with one frame whose marble was
// teleported far off the centerline. The audit must catch it, flag the
// correct frame/marble, and report a Dist above the threshold. This is the
// regression test for the SP9 #96 detector itself — if AuditOutcomeContainment
// ever silently returns nil on a real tunnel event, this test fails.
func TestAuditOutcomeContainmentDetectsFabricatedEscape(t *testing.T) {
	const n = 8
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v9", MarbleCount: n, Forms: equalForms(n)}
	seed := verticalSeeds(1)[0]

	// Place every "contained" marble exactly on the centerline (dist = 0)
	// for the seed-derived course; only then can we be sure any escape the
	// audit reports came from the tamper, not from points that happen to
	// sit outside the bore. NewRNG(seed) here matches what
	// AuditOutcomeContainment does internally, so we get the same Course.
	course := verticalV9(n, NewRNG(seed))
	if len(course.Centerline.pts) == 0 {
		t.Fatal("v9 course produced an empty centerline")
	}
	onCenter := course.Centerline.pts[0]
	pt := [3]float64{onCenter.X, onCenter.Y, onCenter.Z}
	contained := make([][3]float64, n)
	escaped := make([][3]float64, n)
	for i := 0; i < n; i++ {
		contained[i] = pt
		escaped[i] = pt
	}
	const escapeMarble = 3
	// 200 units laterally off the entry point exceeds any procedural bore
	// (boreMaxLateral ≈ 7.1) by two orders of magnitude.
	escaped[escapeMarble] = [3]float64{pt[0] + 200, pt[1], pt[2]}
	out := Outcome{
		Timeline: []Frame{
			{T: 0.0, Points: contained},
			{T: 0.1, Points: escaped},
		},
	}

	escapes, err := AuditOutcomeContainment(desc, seed, out)
	if err != nil {
		t.Fatalf("AuditOutcomeContainment: %v", err)
	}
	if len(escapes) == 0 {
		t.Fatalf("audit missed a 200-unit lateral teleport; expected at least 1 escape")
	}
	e := escapes[0]
	if e.Frame != 1 {
		t.Errorf("escape Frame = %d, want 1 (the tampered frame)", e.Frame)
	}
	if e.Marble != escapeMarble {
		t.Errorf("escape Marble = %d, want %d (the tampered marble index)", e.Marble, escapeMarble)
	}
	if e.Dist <= e.Threshold {
		t.Errorf("escape Dist=%.2f not above Threshold=%.2f", e.Dist, e.Threshold)
	}
	if e.T != 0.1 {
		t.Errorf("escape T=%.2f, want 0.1", e.T)
	}
}

// TestAuditOutcomeContainmentSkipsUnboredTracks confirms the legacy-track
// short-circuit: a track with no enforceable bore must report (nil, nil) —
// not an error and not a false-positive escape — so the orchestrator can
// call the audit unconditionally on any settled round.
func TestAuditOutcomeContainmentSkipsUnboredTracks(t *testing.T) {
	desc := RaceDescriptor{TrackID: "oval", TrackVersion: "v1", MarbleCount: 4, Forms: equalForms(4)}
	out := Outcome{Timeline: []Frame{{T: 0, Points: [][3]float64{{500, 0, 0}}}}}
	escapes, err := AuditOutcomeContainment(desc, domain.Seed{ServerSeed: []byte{0x01}}, out)
	if err != nil {
		t.Fatalf("unbored track audit returned err: %v", err)
	}
	if escapes != nil {
		t.Fatalf("unbored track audit returned %d escapes (want nil); first: %+v", len(escapes), escapes[0])
	}
}

// TestBoreThresholdForCoversProceduralVersions locks the explicit version
// allowlist — a future v13 must be opted in here or the orchestrator will
// silently stop auditing it. v4..v9 share the standard bored-tube envelope
// (boreMaxLateral + slack); v10/v11/v12 prepend a wider horn and use the
// horn-aware threshold (10.3 + slack). Pre-procedural versions (v1, v2, v3)
// and non-vertical tracks (oval) have no enforceable bore — the audit
// reports ok=false.
func TestBoreThresholdForCoversProceduralVersions(t *testing.T) {
	for _, v := range []string{"v4", "v5", "v6", "v7", "v8", "v9", "v10", "v11", "v12"} {
		thr, ok := boreThresholdFor("vertical", v)
		if !ok {
			t.Errorf("vertical@%s not in audit allowlist", v)
		}
		if thr <= 0 {
			t.Errorf("vertical@%s threshold %.2f not positive", v, thr)
		}
	}
	for _, v := range []string{"v1", "v2", "v3"} {
		if _, ok := boreThresholdFor("vertical", v); ok {
			t.Errorf("vertical@%s unexpectedly in audit allowlist", v)
		}
	}
	if _, ok := boreThresholdFor("oval", "v1"); ok {
		t.Errorf("oval@v1 unexpectedly in audit allowlist")
	}
}
