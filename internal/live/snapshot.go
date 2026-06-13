package live

import (
	"time"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/round"
	"github.com/vt/marble-race-betting/internal/sim"
)

// PricedSelection is one row of the published odds board.
type PricedSelection struct {
	Market  string           `json:"market"`
	Outcome string           `json:"outcome"`
	Odds    domain.OddsValue `json:"odds"`    // hundredths (650 == 6.50)
	Decimal string           `json:"decimal"` // human form, e.g. "6.50"
}

// RecentResult is one entry in the "last N races" history shown in the UI.
// Vlad msg 1144 (2026-05-23): «в History должны быт не последние ставки а
// 5 результатов последних забегов» — the History panel previously listed
// the bettor's bets; switch it to a round-result feed so anyone (even a
// non-bettor) can see what just happened. Finish carries the FULL podium
// (winner first), the client picks how many positions to render.
//
// SP9 #79 (Vlad msg 1167, 2026-05-24 — «и время начала добавь в инфорамацию»):
// each entry also carries StartedAt — the server-clock instant the round
// entered RACING. RFC3339 so the client can render it in any local format
// without re-deriving from the round id. Zero value (omitted from JSON) for
// rounds that somehow lacked a recorded start (defensive; shouldn't happen
// after SETTLED, but the client tolerates absence).
// SP9 #104 (Vlad msg 1262, 2026-05-24 — «пиши номер commit полностью без
// обрезания»): each entry also carries the full 64-char SHA-256 commit so
// the History chip can show the unambiguous hex instead of the 12-char
// round_id prefix. Persistence is a separate concern (#103) — this just
// surfaces what the orchestrator already knows.
type RecentResult struct {
	RoundID   string            `json:"round_id"`
	Commit    string            `json:"commit,omitempty"`
	Finish    []domain.MarbleID `json:"finish"`
	StartedAt time.Time         `json:"started_at,omitempty"`
}

// Snapshot is the public view of the current round, safe to serialize to JSON.
// Outcome and Seed appear only once the round has progressed far enough to
// reveal them (RACING and SETTLED respectively), preserving the fairness
// guarantee that the seed is never exposed while bets are live.
type Snapshot struct {
	RoundID    string             `json:"round_id"`
	State      string             `json:"state"`
	Commit     string             `json:"commit"`
	Descriptor sim.RaceDescriptor `json:"descriptor"`
	Board      []PricedSelection  `json:"board"`
	Outcome    *sim.Outcome       `json:"outcome,omitempty"`
	Seed       string             `json:"seed,omitempty"`
	// RaceMs is the wall-clock length of the RACING phase in milliseconds. The
	// server compresses the full virtual timeline into this window; the client
	// scales playback by the same ratio so the marbles stay in sync and don't
	// teleport to the finish at settlement.
	RaceMs int64 `json:"race_ms"`
	// RaceElapsedMs is how long the current round has been in RACING, on the
	// server's clock. A client that loads mid-race anchors its playback to this
	// (raceStart = now - RaceElapsedMs) instead of replaying from the top of the
	// course — without it the race looked ~10s and snapped to the finish. Zero
	// until RACING begins.
	RaceElapsedMs int64 `json:"race_elapsed_ms"`
	// RaceStartsInMs is the authoritative time, in milliseconds, until the round
	// enters RACING (the marbles' actual start). The two pre-race phases run back
	// to back — BETTING_OPEN (Betting) then BETTING_CLOSED (BettingClosed) — so
	// from BETTING_OPEN it is the remaining BO hold plus the whole BC hold, and
	// from BETTING_CLOSED it is the remaining BC hold. Zero from RACING onward
	// (and when no round is live). The client drives its pre-race magical
	// countdown off this so zero lands exactly on the start regardless of the
	// per-round 3D scene-rebuild lag a client-side phase timer suffers (Vlad msg
	// 2265). Display-only — derived from phase entry time + configured durations,
	// never feeds the sim/fairness path.
	RaceStartsInMs int64 `json:"race_starts_in_ms"`
	// RoundEndsInMs is the authoritative time, in milliseconds, until this
	// finished round's podium display ends and the next round replaces the 3D
	// scene. The podium is watched across SETTLED then ARCHIVED (SettleCooldown
	// then BetweenRounds run back to back), so from SETTLED it is the remaining
	// settle hold plus the whole between-rounds hold, and from ARCHIVED it is
	// the remaining between-rounds hold. Zero outside SETTLED/ARCHIVED (and when
	// no round is live). The client drives its finale dissipation burst off this
	// — the podium marbles and the leader crown dissolve in the final ~2.5s
	// before the scene swaps (Vlad msg 2342). Display-only, symmetric with
	// RaceStartsInMs — derived from phase entry time + configured durations,
	// never feeds the sim/fairness path.
	RoundEndsInMs int64 `json:"round_ends_in_ms"`
	// RecentResults is a newest-first window over the last few finished rounds
	// (cap recentResultsCap, currently 5). Empty until the first round settles
	// in this process — there is no persistence, so a restart clears it.
	RecentResults []RecentResult `json:"recent_results,omitempty"`
}

// Snapshot returns a consistent copy of the live round state.
func (o *Orchestrator) Snapshot() Snapshot {
	o.mu.RLock()
	defer o.mu.RUnlock()

	if o.current == nil {
		return Snapshot{State: "IDLE"}
	}
	desc := o.current.Descriptor
	// SP9 #132: prefer the per-round dwell the scheduler is actually using
	// (set by SP9 #115's RacingDwellOverride to outcome.Timeline[-1].T+300ms)
	// over the static Durations.Racing config. Without this the client and
	// server disagree about when RACING ends and the field teleports to the
	// podium on the SETTLED snap. Only meaningful once RACING is entered;
	// the BETTING_* phases keep the static fallback so a mid-betting client
	// gets a sensible upper-bound estimate of the wall-clock window.
	raceMs := o.cfg.Durations.Racing.Milliseconds()
	if o.racingDwellMs > 0 {
		raceMs = o.racingDwellMs
	}
	snap := Snapshot{
		RoundID:    string(o.current.ID),
		State:      o.state.String(),
		Commit:     o.commit,
		Descriptor: desc,
		Board:      o.orderedBoard(desc.MarbleCount),
		RaceMs:     raceMs,
	}
	// Authoritative time until RACING (the marbles' real start), for the client's
	// pre-race countdown (Vlad msg 2265). BETTING_OPEN and BETTING_CLOSED run back
	// to back, so from BO it's the remaining BO hold plus the whole BC hold; from
	// BC it's the remaining BC hold. Anything else (RACING/SETTLED/…) leaves it 0.
	if !o.phaseStartedAt.IsZero() {
		elapsed := o.clock.Now().Sub(o.phaseStartedAt)
		var toStart time.Duration
		switch o.state {
		case round.StateBettingOpen:
			toStart = o.cfg.Durations.Betting + o.cfg.Durations.BettingClosed - elapsed
		case round.StateBettingClosed:
			toStart = o.cfg.Durations.BettingClosed - elapsed
		}
		if toStart > 0 {
			snap.RaceStartsInMs = toStart.Milliseconds()
		}
		// Authoritative time until the finished round's podium display ends and
		// the next round's scene takes over, for the client's finale dissipation
		// burst (Vlad msg 2342). The podium is shown across SETTLED then ARCHIVED
		// (SettleCooldown then BetweenRounds run back to back), so from SETTLED
		// it's the remaining settle hold plus the whole between-rounds hold; from
		// ARCHIVED it's the remaining between-rounds hold. Anything else leaves it 0.
		var toEnd time.Duration
		switch o.state {
		case round.StateSettled:
			toEnd = o.cfg.Durations.SettleCooldown + o.cfg.Durations.BetweenRounds - elapsed
		case round.StateArchived:
			toEnd = o.cfg.Durations.BetweenRounds - elapsed
		}
		if toEnd > 0 {
			snap.RoundEndsInMs = toEnd.Milliseconds()
		}
	}
	// Reveal the outcome only from RACING onward (after bets are closed and the
	// race is being shown), and the plaintext seed only once SETTLED.
	if o.state == round.StateRacing || o.state == round.StateSettled || o.state == round.StateArchived {
		snap.Outcome = o.outcome
		if !o.racingStartedAt.IsZero() {
			if ms := o.clock.Now().Sub(o.racingStartedAt).Milliseconds(); ms > 0 {
				snap.RaceElapsedMs = ms
			}
		}
	}
	if o.seed != "" {
		snap.Seed = o.seed
	}
	if len(o.recentResults) > 0 {
		// Defensive deep copy. The outer slice protects against future
		// pushes growing/rotating the ring while a caller is serializing;
		// the inner Finish copy protects against either a snapshot consumer
		// mutating in place OR a future entry sharing a backing array with
		// the one returned here.
		out := make([]RecentResult, len(o.recentResults))
		for i, r := range o.recentResults {
			fin := make([]domain.MarbleID, len(r.Finish))
			copy(fin, r.Finish)
			out[i] = RecentResult{RoundID: r.RoundID, Commit: r.Commit, Finish: fin, StartedAt: r.StartedAt}
		}
		snap.RecentResults = out
	}
	return snap
}

// CourseForRound returns the seed-derived renderable geometry of the round with
// the given id, but only for the current round once it has reached RACING — the
// same fairness gate as the Outcome (geometry is no more revealing than the
// Timeline, which is also withheld until RACING). It returns geometry only,
// never the seed. The bool is false for any other round id, before RACING, or a
// track with no 3D course (the 1D oval).
func (o *Orchestrator) CourseForRound(roundID string) (sim.CourseDesc, bool) {
	o.mu.RLock()
	defer o.mu.RUnlock()
	if o.current == nil || string(o.current.ID) != roundID || o.course == nil {
		return sim.CourseDesc{}, false
	}
	return *o.course, true
}

// orderedBoard renders the board in catalog order for a stable UI. Caller holds
// at least the read lock.
func (o *Orchestrator) orderedBoard(marbleCount int) []PricedSelection {
	if o.board == nil {
		return nil
	}
	sels := o.cat.AllSelections(marbleCount)
	out := make([]PricedSelection, 0, len(sels))
	for _, s := range sels {
		odds, ok := o.board[s]
		if !ok {
			continue
		}
		out = append(out, PricedSelection{
			Market:  s.Market,
			Outcome: s.Outcome,
			Odds:    odds,
			Decimal: odds.String(),
		})
	}
	return out
}
