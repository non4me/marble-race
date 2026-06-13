package live

import (
	"strconv"
	"testing"
	"time"

	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/odds"
	"github.com/vt/marble-race-betting/internal/round"
	"github.com/vt/marble-race-betting/internal/sim"
)

// manualClock returns a time the test controls, so RaceElapsedMs is exact and
// not subject to wall-clock jitter. After is unused by Snapshot.
type manualClock struct{ now time.Time }

func (c *manualClock) Now() time.Time                       { return c.now }
func (c *manualClock) After(time.Duration) <-chan time.Time { return make(chan time.Time) }

func newSnapshotOrchestrator(clock round.Clock) *Orchestrator {
	cfg := Config{
		Durations:  round.Durations{Betting: time.Second, BettingClosed: time.Second, Racing: 85 * time.Second, SettleCooldown: time.Second, BetweenRounds: time.Second},
		Margins:    odds.DefaultMargins(),
		OddsN:      1,
		Descriptor: DefaultDescriptor,
	}
	return New(markets.DefaultCatalog(), clock, nil, bus.New(8), cfg)
}

// TestSnapshotRaceElapsedGrows checks that once a round is RACING the snapshot
// reports server-clock elapsed since racingStartedAt — the field a mid-race
// client uses to anchor playback instead of replaying from the top.
func TestSnapshotRaceElapsedGrows(t *testing.T) {
	base := time.Date(2026, 5, 21, 12, 0, 0, 0, time.UTC)
	clock := &manualClock{now: base}
	o := newSnapshotOrchestrator(clock)

	o.current = &round.Round{ID: "r1", State: round.StateRacing, Descriptor: DefaultDescriptor()}
	o.state = round.StateRacing
	o.racingStartedAt = base

	// At t=0 elapsed is 0 (not yet positive).
	if got := o.Snapshot().RaceElapsedMs; got != 0 {
		t.Fatalf("elapsed at start = %d, want 0", got)
	}

	// Advance the server clock 30s; the snapshot must reflect it.
	clock.now = base.Add(30 * time.Second)
	if got := o.Snapshot().RaceElapsedMs; got != 30_000 {
		t.Fatalf("elapsed after 30s = %d, want 30000", got)
	}

	// SP9 #132: with no per-round dwell stashed (racingDwellMs == 0), RaceMs
	// falls back to the static Durations.Racing config — the pre-#132 behavior.
	if got := o.Snapshot().RaceMs; got != 85_000 {
		t.Fatalf("race_ms with no override = %d, want 85000", got)
	}
}

// TestSnapshotRaceMsReflectsRacingDwellOverride locks the SP9 #132 fix: when the
// orchestrator stashes a per-round RACING dwell (mirroring SP9 #115's
// RacingDwellOverride = outcome.Timeline[-1].T + 300ms), the snapshot must
// publish that override instead of the static Durations.Racing fallback. Without
// this, the client scales playback by 100s while the server cuts RACING at ~56s
// — and the field teleports to the podium when the SETTLED snap arrives.
func TestSnapshotRaceMsReflectsRacingDwellOverride(t *testing.T) {
	base := time.Date(2026, 5, 25, 12, 0, 0, 0, time.UTC)
	clock := &manualClock{now: base}
	o := newSnapshotOrchestrator(clock)
	o.current = &round.Round{ID: "r1", State: round.StateRacing, Descriptor: DefaultDescriptor()}
	o.state = round.StateRacing
	o.racingStartedAt = base
	// SP9 #115 override math: outcome lasts 56.20 virtual seconds, dwell =
	// 56200 ms + 300 ms render-tail = 56500 ms. The override applies for the
	// rest of this round, so Snapshot during RACING/SETTLED/ARCHIVED reports it.
	o.racingDwellMs = 56_500
	o.outcome = &sim.Outcome{Timeline: []sim.Frame{{T: 56.20}}}

	if got := o.Snapshot().RaceMs; got != 56_500 {
		t.Fatalf("race_ms with override = %d, want 56500", got)
	}

	// SETTLED — the override still applies (the client may still be mid-playback
	// of the same round and needs the same scaling to avoid the teleport bug).
	o.state = round.StateSettled
	if got := o.Snapshot().RaceMs; got != 56_500 {
		t.Fatalf("race_ms in SETTLED = %d, want 56500 (override should hold across the round)", got)
	}

	// Clearing the dwell (as runOneRound does at the start of a fresh round)
	// falls back to the static Durations.Racing value.
	o.racingDwellMs = 0
	if got := o.Snapshot().RaceMs; got != 85_000 {
		t.Fatalf("race_ms after clear = %d, want 85000 (fallback)", got)
	}
}

// TestSnapshotRaceElapsedZeroBeforeRacing checks the field stays 0 while the
// round is still in the betting phase, so the client doesn't anchor early.
func TestSnapshotRaceElapsedZeroBeforeRacing(t *testing.T) {
	base := time.Date(2026, 5, 21, 12, 0, 0, 0, time.UTC)
	clock := &manualClock{now: base.Add(time.Minute)}
	o := newSnapshotOrchestrator(clock)

	o.current = &round.Round{ID: "r1", State: round.StateBettingOpen, Descriptor: DefaultDescriptor()}
	o.state = round.StateBettingOpen
	// racingStartedAt is zero — not yet entered RACING.

	if got := o.Snapshot().RaceElapsedMs; got != 0 {
		t.Fatalf("elapsed before racing = %d, want 0", got)
	}
}

// TestSnapshotRecentResultsRing covers the SP9 #69 ring buffer: newest-first
// order, the cap (recentResultsCap = 5), and that the surfaced Finish slice is
// an independent copy that's safe against later sim mutation.
func TestSnapshotRecentResultsRing(t *testing.T) {
	clock := &manualClock{now: time.Date(2026, 5, 21, 12, 0, 0, 0, time.UTC)}
	o := newSnapshotOrchestrator(clock)
	// A current round must exist for Snapshot to return more than the IDLE
	// sentinel — pick BETTING_OPEN so we don't fall into the outcome branch.
	o.current = &round.Round{ID: "rN", State: round.StateBettingOpen, Descriptor: DefaultDescriptor()}
	o.state = round.StateBettingOpen

	// Push 7 results — only the most recent 5 should survive, newest-first.
	// SP9 #79: each push now carries the RACING-entry instant; we encode i in
	// the second component so the assertion below can verify the timestamp
	// rode through the snapshot without ambiguity.
	base := time.Date(2026, 5, 23, 23, 0, 0, 0, time.UTC)
	// SP9 #104: commit threaded alongside the 12-char round prefix; we make
	// the test commit "c"+id so the round-trip assertion below can verify it
	// surfaced without ambiguity.
	for i := 1; i <= 7; i++ {
		o.pushRecentResultLocked(
			"r"+strconv.Itoa(i),
			"c"+strconv.Itoa(i),
			[]domain.MarbleID{1, 2, 3},
			base.Add(time.Duration(i)*time.Minute),
		)
	}
	snap := o.Snapshot()
	if len(snap.RecentResults) != recentResultsCap {
		t.Fatalf("recent results len = %d, want %d", len(snap.RecentResults), recentResultsCap)
	}
	if snap.RecentResults[0].RoundID != "r7" {
		t.Fatalf("newest = %q, want %q", snap.RecentResults[0].RoundID, "r7")
	}
	if snap.RecentResults[recentResultsCap-1].RoundID != "r3" {
		t.Fatalf("oldest in ring = %q, want %q",
			snap.RecentResults[recentResultsCap-1].RoundID, "r3")
	}

	// SP9 #79: the StartedAt the orchestrator was given must round-trip through
	// the snapshot. r7 → base+7m, r3 → base+3m.
	if got, want := snap.RecentResults[0].StartedAt, base.Add(7*time.Minute); !got.Equal(want) {
		t.Fatalf("newest StartedAt = %s, want %s", got, want)
	}
	if got, want := snap.RecentResults[recentResultsCap-1].StartedAt, base.Add(3*time.Minute); !got.Equal(want) {
		t.Fatalf("oldest StartedAt = %s, want %s", got, want)
	}

	// SP9 #104: the full commit threads through the snapshot alongside RoundID.
	if got, want := snap.RecentResults[0].Commit, "c7"; got != want {
		t.Fatalf("newest Commit = %q, want %q", got, want)
	}
	if got, want := snap.RecentResults[recentResultsCap-1].Commit, "c3"; got != want {
		t.Fatalf("oldest Commit = %q, want %q", got, want)
	}

	// Mutating the stored slice must not affect snapshots returned earlier.
	o.recentResults[0].Finish[0] = 99
	if snap.RecentResults[0].Finish[0] != 1 {
		t.Fatalf("snapshot Finish[0] mutated to %d — defensive copy missing",
			snap.RecentResults[0].Finish[0])
	}
}
