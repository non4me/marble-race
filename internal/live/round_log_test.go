package live

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// sampleRecord returns a representative SETTLED round record used across
// the tests below. Stamping a fixed time keeps the JSON byte-identical so
// the roundtrip assertions can compare verbatim.
func sampleRecord() RoundRecord {
	return RoundRecord{
		RoundID: "abcd1234ef56",
		Commit:  "abcd1234ef5600000000000000000000000000000000000000000000000000aa",
		Seed:    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Descriptor: sim.RaceDescriptor{
			TrackID:      "vertical",
			TrackVersion: "v8",
			MarbleCount:  8,
			Forms:        []int{0, 1, -1, 2, -2, 0, 1, 0},
		},
		RacingStartedAt: time.Date(2026, 5, 24, 18, 35, 0, 0, time.UTC),
		SettledAt:       time.Date(2026, 5, 24, 18, 35, 58, 0, time.UTC),
		Finish:          []domain.MarbleID{3, 7, 1, 5, 8, 2, 6, 4},
		SimVersion:      "vertical@v8",
	}
}

// TestJSONLAppendRoundTrip is the primary cross-check: write a record, read
// it back via the public file API, and assert byte-for-byte equality of every
// field. If this regresses, repro of a past round becomes unreliable because
// the record on disk won't faithfully reflect what happened.
func TestJSONLAppendRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "rounds.jsonl")
	logger, err := NewJSONLRoundLog(path)
	if err != nil {
		t.Fatalf("NewJSONLRoundLog: %v", err)
	}
	rec := sampleRecord()
	logger.Append(rec)

	got, err := ReadRoundLog(path)
	if err != nil {
		t.Fatalf("ReadRoundLog: %v", err)
	}
	if len(got) != 1 {
		t.Fatalf("expected 1 record, got %d", len(got))
	}
	// Compare via JSON to avoid time.Location pointer-equality noise.
	want, _ := json.Marshal(rec)
	have, _ := json.Marshal(got[0])
	if !bytes.Equal(want, have) {
		t.Fatalf("record round-trip mismatch:\n want %s\n have %s", want, have)
	}
}

// TestJSONLAppendIsOneLinePerRecord pins the on-disk format: exactly one
// trailing newline per record, no embedded newlines, no whitespace prefix.
// Other tooling (jq, grep, tail -F) depends on this.
func TestJSONLAppendIsOneLinePerRecord(t *testing.T) {
	buf := &bytes.Buffer{}
	logger := newJSONLRoundLogWriter(buf)
	logger.Append(sampleRecord())
	logger.Append(sampleRecord())

	out := buf.String()
	if !strings.HasSuffix(out, "\n") {
		t.Fatalf("expected trailing newline, got %q", out[max(0, len(out)-10):])
	}
	lines := strings.Split(strings.TrimSuffix(out, "\n"), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %d (%q)", len(lines), out)
	}
	for i, l := range lines {
		if strings.Contains(l, "\n") || strings.HasPrefix(l, " ") {
			t.Errorf("line %d malformed: %q", i, l)
		}
		var r RoundRecord
		if err := json.Unmarshal([]byte(l), &r); err != nil {
			t.Errorf("line %d not valid JSON: %v", i, err)
		}
	}
}

// TestJSONLReadSkipsMalformed protects readers from a corrupt mid-file line
// (e.g. partial write on power loss). One bad line must not poison the rest.
func TestJSONLReadSkipsMalformed(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "rounds.jsonl")
	rec := sampleRecord()
	good, _ := json.Marshal(rec)
	body := append(good, '\n')
	body = append(body, []byte("not-a-json\n")...)
	body = append(body, good...)
	body = append(body, '\n')
	if err := os.WriteFile(path, body, 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	got, err := ReadRoundLog(path)
	if err != nil {
		t.Fatalf("ReadRoundLog: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("expected 2 good records, got %d", len(got))
	}
}

// TestJSONLAppendIsConcurrent exercises the per-logger mutex. With many
// goroutines appending at once the file must contain exactly N lines, all
// parseable — a missing serialization would manifest as interleaved bytes.
func TestJSONLAppendIsConcurrent(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "rounds.jsonl")
	logger, err := NewJSONLRoundLog(path)
	if err != nil {
		t.Fatalf("NewJSONLRoundLog: %v", err)
	}
	const n = 50
	done := make(chan struct{})
	for i := 0; i < n; i++ {
		go func() {
			logger.Append(sampleRecord())
			done <- struct{}{}
		}()
	}
	for i := 0; i < n; i++ {
		<-done
	}
	got, err := ReadRoundLog(path)
	if err != nil {
		t.Fatalf("ReadRoundLog: %v", err)
	}
	if len(got) != n {
		t.Fatalf("expected %d records under concurrent append, got %d", n, len(got))
	}
}

// TestNopRoundLogNeverPanics ensures the default RoundLog can absorb any
// record without side effects — important because DefaultConfig assigns
// NopRoundLog when MARBLE_ROUND_LOG is unset and the orchestrator calls
// Append unconditionally.
func TestNopRoundLogNeverPanics(t *testing.T) {
	var log RoundLog = NopRoundLog{}
	log.Append(RoundRecord{}) // empty
	log.Append(sampleRecord())
}
