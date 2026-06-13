package sim

import (
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

func descFor(track, version string, n int) RaceDescriptor {
	forms := make([]int, n)
	return RaceDescriptor{TrackID: track, TrackVersion: version, MarbleCount: n, Forms: forms}
}

func seedHex(t *testing.T, h string) domain.Seed {
	t.Helper()
	s, err := domain.SeedFromHex(h)
	if err != nil {
		t.Fatalf("seed %q: %v", h, err)
	}
	return s
}

func TestSimulateAnyRoutesToCourseFor3DTrack(t *testing.T) {
	out, err := SimulateAny(descFor("vertical", "v1", 8), seedHex(t, "01020304"))
	if err != nil {
		t.Fatalf("SimulateAny vertical@v1: %v", err)
	}
	if len(out.Finish) != 8 {
		t.Fatalf("finish len = %d, want 8", len(out.Finish))
	}
	if len(out.Timeline) == 0 || len(out.Timeline[0].Points) != 8 {
		t.Errorf("3D track must carry per-marble Points in frames; got %d frames", len(out.Timeline))
	}
}

func TestSimulateAnyRoutesToLegacyFor1DTrack(t *testing.T) {
	out, err := SimulateAny(descFor("oval", "v1", 8), seedHex(t, "05060708"))
	if err != nil {
		t.Fatalf("SimulateAny oval@v1: %v", err)
	}
	if len(out.Finish) != 8 {
		t.Fatalf("finish len = %d, want 8", len(out.Finish))
	}
	if len(out.Timeline) > 0 && len(out.Timeline[0].Points) != 0 {
		t.Errorf("1D track must not carry Points; got %d", len(out.Timeline[0].Points))
	}
}

func TestSimulateAnyUnknownTrack(t *testing.T) {
	if _, err := SimulateAny(descFor("nope", "v9", 4), seedHex(t, "00")); err == nil {
		t.Error("expected error for unknown track")
	}
}
