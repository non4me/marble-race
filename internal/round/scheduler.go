package round

import (
	"context"
	"os"
	"strconv"
	"time"
)

// Clock abstracts time so the scheduler can be driven deterministically in
// tests. After returns a channel that fires once d has elapsed.
type Clock interface {
	Now() time.Time
	After(d time.Duration) <-chan time.Time
}

// RealClock is the production Clock backed by the wall clock.
type RealClock struct{}

func (RealClock) Now() time.Time                         { return time.Now() }
func (RealClock) After(d time.Duration) <-chan time.Time { return time.After(d) }

// Durations configures how long the scheduler holds each phase. Demo defaults
// are compressed relative to the spec's 90–120s production cadence.
type Durations struct {
	Betting        time.Duration // BETTING_OPEN window (ROUND-4, default 30s)
	BettingClosed  time.Duration // BETTING_CLOSED hold — pre-race show window (SP9 #78 Phase 2)
	Racing         time.Duration // RACING playback length
	SettleCooldown time.Duration // SETTLED -> ARCHIVED (ROUND-11)
	BetweenRounds  time.Duration // mandatory cool-down before next round (ROUND-13, >= 30s)
}

// DefaultDurations returns demo-compressed phase timings. The defaults suit the
// short 2D oval; each is overridable in seconds via the environment so a deploy
// can match the RACING window to the chosen course. In particular the long-form
// vertical@v2 descent is ~60 s, so MARBLE_RACING_SEC should be set near 60 to
// play it back at natural (~1:1) speed instead of heavily time-compressed.
func DefaultDurations() Durations {
	return Durations{
		Betting: envDurationSec("MARBLE_BETTING_SEC", 30*time.Second),
		// SP9 #78 Phase 2 (Vlad msg 1164 — «шары… должны выкатываться рандомно
		// и занимать стартовую позицию в одну линию и старт должен быть после
		// того как все шары заняли линю старта»): a 5s window after betting
		// closes for the client to play the release-from-cage + lineup
		// animation before RACING playback begins. Server timeline is unchanged
		// (RACING still anchored at racingStartedAt); this just delays the
		// transition into RACING so the lineup choreography fits without
		// having to fast-forward into a race already in progress.
		BettingClosed:  envDurationSec("MARBLE_BETTING_CLOSED_SEC", 5*time.Second),
		Racing:         envDurationSec("MARBLE_RACING_SEC", 12*time.Second),
		SettleCooldown: envDurationSec("MARBLE_SETTLE_SEC", 5*time.Second),
		BetweenRounds:  envDurationSec("MARBLE_BETWEEN_SEC", 5*time.Second),
	}
}

// envDurationSec reads a positive number of seconds from the environment,
// falling back to def when the variable is unset, unparsable, or non-positive.
func envDurationSec(key string, def time.Duration) time.Duration {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.ParseFloat(v, 64); err == nil && n > 0 {
			return time.Duration(n * float64(time.Second))
		}
	}
	return def
}

// phaseHold maps the state a round is entering to how long it dwells there
// before the scheduler advances it again. States not present advance with no
// delay (e.g. BETTING_CLOSED immediately becomes RACING after simulation).
func (d Durations) phaseHold(s State) time.Duration {
	switch s {
	case StateBettingOpen:
		return d.Betting
	case StateBettingClosed:
		// SP9 #78 Phase 2: hold here so the client can play the release+lineup
		// intro before RACING playback starts. Zero means "advance immediately"
		// (the pre-SP9-#78-P2 behaviour); a positive duration creates the
		// pre-race show window.
		return d.BettingClosed
	case StateRacing:
		return d.Racing
	case StateSettled:
		return d.SettleCooldown
	default:
		return 0
	}
}

// RunRound drives a single round from its current state through ARCHIVED,
// holding each phase for its configured duration on the supplied clock. It
// returns early (without error) if ctx is cancelled. A simulation failure
// voids the round rather than aborting the cycle. After every successful state
// change the optional Hook is invoked synchronously in this goroutine, letting
// an orchestrator mirror state and run per-phase side effects (e.g. settlement)
// without racing the scheduler.
func (s *Scheduler) RunRound(ctx context.Context, r *Round) error {
	for r.State != StateArchived && r.State != StateVoid {
		select {
		case <-ctx.Done():
			return nil
		default:
		}
		hold := s.durations.phaseHold(r.State)
		// SP9 #115 (Vlad msg 1332 — «начинай следующий цикл через 15 секунд
		// после того как последний шар достиг финиша»): for RACING, allow the
		// orchestrator to override the dwell with a per-round value derived
		// from the actual outcome timeline (so RACING ends exactly when the
		// last marble crosses the line, instead of holding a fixed Racing
		// window that varies wildly above or below the real race length).
		// Falls back to Durations.Racing when no override is set or the
		// override returns 0 (defensive: empty timeline, no outcome yet, etc.).
		if r.State == StateRacing && s.RacingDwellOverride != nil {
			if d := s.RacingDwellOverride(r); d > 0 {
				hold = d
			}
		}
		if hold > 0 {
			select {
			case <-ctx.Done():
				return nil
			case <-s.clock.After(hold):
			}
		}
		if err := r.Advance(); err != nil {
			// Treat an advance failure (e.g. bad descriptor at sim time) as a void.
			if voidErr := r.Void(err.Error()); voidErr != nil {
				return voidErr
			}
			s.notify(r)
			break
		}
		s.notify(r)
	}
	// Drain the void path to ARCHIVED if we voided above.
	if r.State == StateVoid {
		if err := r.transition(StateArchived); err != nil {
			return err
		}
		s.notify(r)
	}
	return nil
}

func (s *Scheduler) notify(r *Round) {
	if s.Hook != nil {
		s.Hook(r)
	}
}

// Scheduler drives rounds through their lifecycle on a clock.
type Scheduler struct {
	clock     Clock
	durations Durations

	// Hook, if set, is called synchronously after each successful state change
	// with the round in its new state. It must not block for long.
	Hook func(*Round)

	// RacingDwellOverride, if set, is consulted at RACING-entry hold time to
	// pick a per-round Racing dwell from the round's outcome (typically
	// outcome.Timeline[-1].T so RACING ends exactly when the last marble
	// crosses the line). Returning 0 or leaving this nil falls back to the
	// static Durations.Racing. SP9 #115 (Vlad msg 1332).
	RacingDwellOverride func(*Round) time.Duration
}

// NewScheduler builds a scheduler with the given clock and phase durations.
func NewScheduler(clock Clock, d Durations) *Scheduler {
	return &Scheduler{clock: clock, durations: d}
}
