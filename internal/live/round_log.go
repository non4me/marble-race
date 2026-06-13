// Round persistence — append-only JSONL log of every settled round.
//
// SP9 #103 (Vlad msg 1260, 2026-05-24): a screenshot of a ball tunneling
// through the track arrived with only the truncated commit `ef93b13e59732…`.
// Postgres has bets/ledger/wallets — round metadata (seed, commit, descriptor)
// lived in the orchestrator's memory and was lost on restart, so the specific
// complaint could not be replayed byte-for-byte.
//
// This file fixes the structural cause: at SETTLED, the orchestrator appends
// one JSON record per round to a configured log path. The `cmd/repro` tool
// reads the file, finds a record by commit (full or prefix), and re-runs the
// sim from the persisted seed to verify the finish matches — the same proof
// that backs the provably-fair guarantee, surfaced as a debugging tool.
//
// Concurrency: appends are short and synchronous on the scheduler goroutine
// (onTransition). A POSIX O_APPEND write up to PIPE_BUF (4096 bytes) is
// atomic, and a serialized record is well under that ceiling — no per-file
// lock needed. A nil RoundLog (default) disables persistence entirely.

package live

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"sync"
	"time"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// RoundRecord is one persisted round. Fields are the minimum needed to
// re-derive the race byte-for-byte (Seed + Descriptor + SimVersion) plus the
// human-facing identifiers (RoundID, Commit) for lookup and the observed
// outcome (Finish) so repro can compare expected against actual.
//
// JSON tag names are kebab-free snake_case to match the rest of the API. Times
// serialize as RFC3339 to round-trip in `cmd/repro`.
type RoundRecord struct {
	RoundID         string             `json:"round_id"`
	Commit          string             `json:"commit"`
	Seed            string             `json:"seed"`
	Descriptor      sim.RaceDescriptor `json:"descriptor"`
	RacingStartedAt time.Time          `json:"racing_started_at"`
	SettledAt       time.Time          `json:"settled_at"`
	Finish          []domain.MarbleID  `json:"finish"`
	// SimVersion locks the record against silent sim drift. A repro that
	// disagrees with the persisted finish but ran on a different SimVersion
	// is not a fairness break — it is the expected behaviour when a deploy
	// rolls a new sim version. The provably-fair invariant ("same version
	// + same seed → same outcome forever") holds per version; cross-version
	// repro is a separate question.
	SimVersion string `json:"sim_version,omitempty"`
}

// RoundLog is the orchestrator's hook for persisting a finished round.
// Implementations MUST be safe for concurrent use, MUST NOT block the
// scheduler for more than a few milliseconds, and MUST NOT return errors
// that the orchestrator is expected to handle — settlement happens regardless
// of whether the audit write succeeds.
type RoundLog interface {
	Append(r RoundRecord)
}

// NopRoundLog discards everything. Used as the default so the orchestrator
// can call Append unconditionally without nil-checks.
type NopRoundLog struct{}

func (NopRoundLog) Append(RoundRecord) {}

// JSONLRoundLog appends one JSON object per line to a writer. The zero value
// is unusable — construct with NewJSONLRoundLog.
type JSONLRoundLog struct {
	mu sync.Mutex
	w  io.Writer
	// path is recorded only for log messages on write failure.
	path string
}

// NewJSONLRoundLog opens path for append, creating it if missing with 0o644
// permissions, and returns a RoundLog that writes one JSON line per record.
// The file handle stays open for the orchestrator's lifetime; on process exit
// the OS closes it. There is no rotation — at ~30 rounds/hour the file grows
// ~300 KB/day, three orders of magnitude below anything worth rotating before
// year-scale operation.
func NewJSONLRoundLog(path string) (*JSONLRoundLog, error) {
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, fmt.Errorf("open round log %s: %w", path, err)
	}
	return &JSONLRoundLog{w: f, path: path}, nil
}

// newJSONLRoundLogWriter is a test seam that lets unit tests inject a bytes
// buffer in place of the file handle. Not exported.
func newJSONLRoundLogWriter(w io.Writer) *JSONLRoundLog {
	return &JSONLRoundLog{w: w, path: "<memory>"}
}

// Append serialises one record to a single line. Errors are logged but never
// returned — the scheduler must not stall on a degraded disk.
func (l *JSONLRoundLog) Append(r RoundRecord) {
	line, err := json.Marshal(r)
	if err != nil {
		log.Printf("round_log: marshal failed for %s: %v", r.Commit, err)
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, err := l.w.Write(append(line, '\n')); err != nil {
		log.Printf("round_log: append to %s failed for %s: %v", l.path, r.Commit, err)
	}
}

// ReadRoundLog reads every record from path. Returns the records in file order
// (oldest-first) — the caller picks the lookup strategy. Malformed lines are
// skipped with a log; one corrupt line should not prevent reading the rest.
func ReadRoundLog(path string) ([]RoundRecord, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read round log %s: %w", path, err)
	}
	return parseRoundLog(data), nil
}

// parseRoundLog parses raw JSONL bytes. Split out from ReadRoundLog so tests
// can feed a buffer without a filesystem round-trip.
func parseRoundLog(data []byte) []RoundRecord {
	if len(data) == 0 {
		return nil
	}
	var out []RoundRecord
	start := 0
	for i := 0; i <= len(data); i++ {
		if i == len(data) || data[i] == '\n' {
			if i > start {
				var r RoundRecord
				if err := json.Unmarshal(data[start:i], &r); err != nil {
					log.Printf("round_log: skipping malformed line: %v", err)
				} else {
					out = append(out, r)
				}
			}
			start = i + 1
		}
	}
	return out
}
