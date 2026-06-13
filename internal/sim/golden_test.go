package sim

import (
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

// update regenerates the golden file: `go test ./internal/sim -run Golden -update`.
var update = flag.Bool("update", false, "update golden files")

// goldenCase is a fixed descriptor+seed whose outcome must never drift. If a
// change to the simulator alters this, it is a determinism break and requires a
// track_version bump (not a silent golden update).
func goldenCase(t *testing.T) (RaceDescriptor, domain.Seed) {
	t.Helper()
	seed, err := domain.SeedFromHex("0123456789abcdeffedcba98765432100123456789abcdeffedcba9876543210")
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
	desc := RaceDescriptor{
		TrackID:      "oval",
		TrackVersion: "v1",
		MarbleCount:  8,
		Forms:        []int{2, -1, 0, 1, -2, 0, 2, -1},
	}
	return desc, seed
}

func TestGoldenOutcome(t *testing.T) {
	desc, seed := goldenCase(t)
	out, err := Simulate(desc, seed)
	if err != nil {
		t.Fatalf("Simulate: %v", err)
	}
	// Lock finish + checkpoints (the audit-relevant outputs). The timeline is
	// playback-only and excluded to keep the golden small.
	got, err := json.MarshalIndent(struct {
		Finish      []domain.MarbleID   `json:"finish"`
		Checkpoints [][]domain.MarbleID `json:"checkpoints"`
	}{out.Finish, out.Checkpoints}, "", "  ")
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	got = append(got, '\n')

	path := filepath.Join("testdata", "golden_outcome.json")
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
		t.Fatalf("outcome drifted from golden.\n--- got ---\n%s\n--- want ---\n%s", got, want)
	}
}
