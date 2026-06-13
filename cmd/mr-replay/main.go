// Command mr-replay re-runs a race from its public inputs (seed + descriptor)
// and prints the resulting Outcome. It is the reference implementation of the
// provably-fair verification any auditor — or the in-browser WASM verifier —
// performs: given the revealed server seed and the race descriptor, the finish
// order is reproducible byte-for-byte.
//
// SP9 #103 (Vlad msg 1260 ball-tunneling complaint): mr-replay also accepts
// `-commit <hex>` + `-log <path>` to load a persisted round record from the
// orchestrator's JSONL audit log and replay it. When the persisted Finish is
// present, mr-replay compares the recomputed finish against it and exits
// non-zero on mismatch — this turns the tool into a one-shot witness that
// the provably-fair invariant held for that specific past round.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"reflect"
	"strconv"
	"strings"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/live"
	"github.com/vt/marble-race-betting/internal/sim"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "mr-replay:", err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("mr-replay", flag.ContinueOnError)
	var (
		seedHex   = fs.String("seed", "", "hex-encoded server seed (required unless -commit is given)")
		track     = fs.String("track", "oval", "track id")
		version   = fs.String("track-version", "v1", "track version")
		marbles   = fs.Int("marbles", 8, "number of marbles")
		formsCSV  = fs.String("forms", "", "comma-separated per-marble form ratings; default all 0")
		withTime  = fs.Bool("timeline", false, "include the playback timeline in output")
		commitHex = fs.String("commit", "", "round commit (full 64-hex or prefix) to look up in -log")
		logPath   = fs.String("log", os.Getenv("MARBLE_ROUND_LOG"), "JSONL round-log path; defaults to $MARBLE_ROUND_LOG")
	)
	if err := fs.Parse(args); err != nil {
		return err
	}

	// Branch on whether the user gave us a commit (replay from audit log) or
	// a raw seed (replay from CLI inputs). Mixing both isn't useful so we
	// pick commit-mode whenever -commit is set and ignore the other flags
	// that would conflict (track/version/forms come from the record).
	var (
		desc        sim.RaceDescriptor
		seed        domain.Seed
		persistedID string
		expected    []domain.MarbleID
	)
	if *commitHex != "" {
		if *logPath == "" {
			return fmt.Errorf("-commit requires -log <path> or $MARBLE_ROUND_LOG")
		}
		rec, err := findRecord(*logPath, *commitHex)
		if err != nil {
			return err
		}
		s, err := domain.SeedFromHex(rec.Seed)
		if err != nil {
			return fmt.Errorf("seed in record %s: %w", rec.Commit, err)
		}
		seed = s
		desc = rec.Descriptor
		persistedID = rec.Commit
		expected = rec.Finish
	} else {
		if *seedHex == "" {
			return fmt.Errorf("-seed is required (or use -commit + -log)")
		}
		s, err := domain.SeedFromHex(*seedHex)
		if err != nil {
			return err
		}
		seed = s
		forms, err := parseForms(*formsCSV, *marbles)
		if err != nil {
			return err
		}
		desc = sim.RaceDescriptor{
			TrackID:      *track,
			TrackVersion: *version,
			MarbleCount:  *marbles,
			Forms:        forms,
		}
	}

	// SimulateAny is the canonical race entrypoint — same one the orchestrator
	// drives at settlement (internal/round/lifecycle.go) and the in-browser
	// WASM verifier embeds (cmd/sim-wasm). It dispatches to SimulateCourse for
	// 3D registered tracks (vertical@vN, the production line) and falls back
	// to the 1D legacy sim.Simulate for oval@v1. Replay MUST use the same
	// router or any 3D-track audit would mismatch on the dispatcher alone.
	outcome, err := sim.SimulateAny(desc, seed)
	if err != nil {
		return err
	}

	result := struct {
		Commit      string              `json:"commit"`
		Seed        string              `json:"seed"`
		Descriptor  sim.RaceDescriptor  `json:"descriptor"`
		Finish      []domain.MarbleID   `json:"finish"`
		Checkpoints [][]domain.MarbleID `json:"checkpoints"`
		Timeline    []sim.Frame         `json:"timeline,omitempty"`
		// Verified is populated only in -commit mode; it tells the caller
		// whether the recomputed finish matched the one we persisted at
		// settlement. A "false" here on the SAME sim_version is a fairness
		// alarm; on a different version it is the expected behaviour.
		Verified  *bool             `json:"verified,omitempty"`
		Expected  []domain.MarbleID `json:"expected,omitempty"`
		PersistID string            `json:"persisted_commit,omitempty"`
	}{
		Commit:      seed.Commit(),
		Seed:        seed.Hex(),
		Descriptor:  desc,
		Finish:      outcome.Finish,
		Checkpoints: outcome.Checkpoints,
	}
	if *withTime {
		result.Timeline = outcome.Timeline
	}
	if expected != nil {
		ok := reflect.DeepEqual(outcome.Finish, expected)
		result.Verified = &ok
		result.Expected = expected
		result.PersistID = persistedID
	}

	enc := json.NewEncoder(out)
	enc.SetIndent("", "  ")
	if err := enc.Encode(result); err != nil {
		return err
	}
	if result.Verified != nil && !*result.Verified {
		return fmt.Errorf("REPRO MISMATCH: recomputed finish differs from persisted; see -log for the on-record outcome")
	}
	return nil
}

// findRecord locates a single round record in the JSONL log by commit prefix
// match. A 12-char prefix (the public round_id) is enough to disambiguate at
// the rates we run; longer is always accepted. Returns an error when zero or
// multiple records match — both are operator surprises worth surfacing.
func findRecord(path, prefix string) (live.RoundRecord, error) {
	prefix = strings.ToLower(strings.TrimSpace(prefix))
	if prefix == "" {
		return live.RoundRecord{}, fmt.Errorf("commit prefix is empty")
	}
	all, err := live.ReadRoundLog(path)
	if err != nil {
		return live.RoundRecord{}, err
	}
	var hits []live.RoundRecord
	for _, r := range all {
		if strings.HasPrefix(strings.ToLower(r.Commit), prefix) {
			hits = append(hits, r)
		}
	}
	switch len(hits) {
	case 0:
		return live.RoundRecord{}, fmt.Errorf("no round in %s with commit prefix %s (read %d records)", path, prefix, len(all))
	case 1:
		return hits[0], nil
	default:
		return live.RoundRecord{}, fmt.Errorf("commit prefix %s is ambiguous: %d records match (give more chars)", prefix, len(hits))
	}
}

// parseForms turns a "1,-2,0,..." string into a per-marble slice. An empty
// string yields all-zero forms of length n.
func parseForms(csv string, n int) ([]int, error) {
	if strings.TrimSpace(csv) == "" {
		return make([]int, n), nil
	}
	parts := strings.Split(csv, ",")
	if len(parts) != n {
		return nil, fmt.Errorf("forms has %d values, want %d (one per marble)", len(parts), n)
	}
	forms := make([]int, n)
	for i, p := range parts {
		v, err := strconv.Atoi(strings.TrimSpace(p))
		if err != nil {
			return nil, fmt.Errorf("form %d: %w", i, err)
		}
		forms[i] = v
	}
	return forms, nil
}
