// Package live is the orchestration layer that turns the pure bounded contexts
// (round lifecycle, odds, settlement) into a continuously running game. The
// Orchestrator owns the current round, computes its odds board, drives it
// through the scheduler, settles it, and exposes a thread-safe snapshot plus
// the bet.Book the acceptance gateway depends on.
//
// Concurrency model: a single scheduler goroutine drives the current round and,
// via the scheduler Hook, mirrors state into the Orchestrator and runs
// settlement — all in that one goroutine. HTTP-facing reads (Snapshot, Book)
// take the RWMutex. Nothing else mutates the shared fields, so there is no race
// between progression and reads.
package live

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/odds"
	"github.com/vt/marble-race-betting/internal/round"
	"github.com/vt/marble-race-betting/internal/settle"
	"github.com/vt/marble-race-betting/internal/sim"
)

// Config tunes the orchestrator.
type Config struct {
	Durations  round.Durations
	Margins    odds.Margins
	OddsN      int                       // Monte-Carlo samples per board (more = smoother priors)
	Descriptor func() sim.RaceDescriptor // race shape per round

	// InRunningTick is how often, during RACING, the in-running board is repriced
	// from the marbles' interpolated positions and the in-running settlement check
	// runs. Zero disables the in-running loop entirely (pre-race markets only).
	InRunningTick time.Duration
	// InRunningClock drives the in-running ticker. It is deliberately separate
	// from the scheduler clock so tests can step the two independently; defaults
	// to RealClock when the in-running loop is enabled.
	InRunningClock round.Clock

	// RoundLog persists one record per settled round (SP9 #103 — prereq for
	// reproducing player complaints like #96 ball-tunneling). Nil is treated
	// as NopRoundLog: the orchestrator still runs, just without an audit
	// trail. DefaultConfig opens a JSONL writer at $MARBLE_ROUND_LOG when
	// that env var is set; tests inject a buffer-backed writer directly.
	RoundLog RoundLog
	// SimVersion is stamped into every persisted round record so a future
	// `cmd/repro` mismatch can be attributed to a sim change rather than a
	// fairness break. Plumbed from the deploy (build sha, version tag, etc.)
	// — defaults to MARBLE_VERSION+MARBLE_TRACK if unset.
	SimVersion string
}

// DefaultConfig is the demo configuration. OddsN defaults to 1200 Monte-Carlo
// samples — enough for ~1% standard error on win probability while keeping
// per-round pricing viable for the heavy 3D course sim — and is overridable via
// MARBLE_ODDS_N. (Odds are demo priors only; provably-fair settlement does not
// depend on them.)
func DefaultConfig() Config {
	cfg := Config{
		Durations:      round.DefaultDurations(),
		Margins:        odds.DefaultMargins(),
		OddsN:          envInt("MARBLE_ODDS_N", 1200),
		Descriptor:     DefaultDescriptor,
		InRunningTick:  time.Second,
		InRunningClock: round.RealClock{},
		RoundLog:       NopRoundLog{},
		SimVersion:     defaultSimVersion(),
	}
	if path := os.Getenv("MARBLE_ROUND_LOG"); path != "" {
		log, err := NewJSONLRoundLog(path)
		if err != nil {
			// A misconfigured path must not stop the service — the round log
			// is an audit trail, not on the betting hot path. Surface the
			// failure to operators via stderr and run with NopRoundLog.
			fmt.Fprintf(os.Stderr, "round_log: %v — running without persistence\n", err)
		} else {
			cfg.RoundLog = log
		}
	}
	return cfg
}

// defaultSimVersion stamps records with the active track id + version so a
// later repro mismatch can be attributed to a deploy change rather than a
// fairness break. Format: "<track>@<version>" e.g. "vertical@v8".
func defaultSimVersion() string {
	t := os.Getenv("MARBLE_TRACK")
	v := os.Getenv("MARBLE_VERSION")
	if t == "" {
		t = "oval"
	}
	if v == "" {
		v = "v1"
	}
	return t + "@" + v
}

// envInt reads a positive integer from the environment, falling back to def when
// unset, unparsable, or non-positive.
func envInt(key string, def int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return def
}

// DefaultDescriptor builds an 8-marble race with random per-marble form. The
// track defaults to the legacy 2D oval@v1 but can be switched at deploy time via
// MARBLE_TRACK / MARBLE_VERSION (e.g. MARBLE_TRACK=vertical for the 3D course).
// An override that does not resolve to a registered 3D course is ignored, so a
// misconfiguration falls back to the always-green oval rather than failing.
func DefaultDescriptor() sim.RaceDescriptor {
	const n = 8
	forms := make([]int, n)
	for i := range forms {
		forms[i] = rand.IntN(5) - 2 // [-2, 2]
	}
	track, version := "oval", "v1"
	if t := os.Getenv("MARBLE_TRACK"); t != "" {
		v := os.Getenv("MARBLE_VERSION")
		if v == "" {
			v = "v1"
		}
		// CourseExists (not LookupCourse) so a PROCEDURAL track like vertical@v3,
		// which has no static builder and is assembled per-seed, is also accepted —
		// otherwise a v3 deploy would silently fall back to the 1D oval.
		if sim.CourseExists(t, v) {
			track, version = t, v
		}
	}
	return sim.RaceDescriptor{TrackID: track, TrackVersion: version, MarbleCount: n, Forms: forms}
}

// EvSettleError is published when settling a round fails (demo observability).
const EvSettleError bus.EventKind = "SettleError"

// EvInRunning is published on every in-running tick once a repriced board is
// live, so the API layer can nudge clients to refetch the snapshot mid-race.
const EvInRunning bus.EventKind = "InRunning"

// Orchestrator runs the perpetual round cycle.
type Orchestrator struct {
	cat       *markets.Catalog
	scheduler *round.Scheduler
	clock     round.Clock
	settler   *settle.Engine
	b         *bus.Bus
	cfg       Config

	mu      sync.RWMutex
	counter int
	current *round.Round
	board   odds.Board
	state   round.State
	commit  string
	seed    string
	outcome *sim.Outcome
	// course is the current round's seed-derived geometry, mirrored from RACING
	// onward (like outcome) so /api/course can serve it by round_id. Geometry
	// only — the seed stays sealed in the round until SETTLED. Nil for the 1D oval.
	course *sim.CourseDesc

	// racingStartedAt is the clock time the current round entered RACING. The
	// snapshot exposes elapsed-since as race_elapsed_ms so a client that loads
	// mid-race syncs playback to the server's progress instead of replaying from
	// the top of the course (which made the race look ~10s and snap to the
	// finish). Zero until the first RACING entry.
	racingStartedAt time.Time

	// phaseStartedAt is the clock time the current round entered its CURRENT
	// state (set on every mirrored transition in observe). The snapshot derives
	// race_starts_in_ms from it — the authoritative time until RACING begins —
	// so the client's pre-race countdown can reach zero exactly when the marbles
	// start, immune to the per-round 3D scene-rebuild lag a client-side phase
	// timer suffers (Vlad msg 2265). Display-only; never feeds the sim.
	phaseStartedAt time.Time

	// racingDwellMs is the actual wall-clock length of the current round's
	// RACING phase in milliseconds — mirrors what scheduler.RacingDwellOverride
	// returns for this round so Snapshot can publish the SP9 #115 override value
	// instead of the static Durations.Racing window.
	//
	// SP9 #132 (Vlad msg 1388 — «финиш стал скомканым и шары портируются после
	// того как докатился первый»): without this, snapshot.race_ms always reported
	// 100000 (= MARBLE_RACING_SEC=100s) even though SP9 #115 actually ended
	// RACING at outcome.Timeline[-1].T+300ms ≈ 56s for a typical seed. The client
	// scaled wall→virtual by 100, so at the moment the server transitioned to
	// SETTLED (~56s real) the client's virtual time was still ≈ 31s (mid-race,
	// leader not yet crossed on the client display). The Race3D scene then
	// snapped to FINALE_PODIUM state and the marbles teleported from mid-race
	// positions to the podium — exactly the symptom Vlad reported.
	//
	// Recomputed on each RACING entry; reset to 0 on round end so the snapshot
	// falls back to the static Durations.Racing value while no round is racing.
	// Guarded by mu like the rest of the round-state mirror.
	racingDwellMs int64

	// inRunningStop, when non-nil, closes the active in-running ticker goroutine.
	// Guarded by mu; created on RACING entry, closed when RACING ends.
	inRunningStop chan struct{}

	// recentResults is a newest-first ring of the last recentResultsCap finished
	// rounds, exposed via Snapshot so the History panel can render the last
	// few outcomes without a separate endpoint (Vlad msg 1144 — SP9 #69).
	// Populated on SETTLED transition; never persisted across process restarts.
	recentResults []RecentResult

	// SP9 #115b (task #121): pipeline next-round priors so the CPU-heavy
	// ConditionedPriors call overlaps with the current round's RACING +
	// SETTLED window instead of serializing into the inter-round gap. Without
	// this, the post-last-finish gap is SETTLE + BETWEEN + priors(~8 s on
	// Castle) ≈ 15 s; with it the gap collapses to SETTLE + BETWEEN, freeing
	// the ~8 s priors window for a longer podium watch without raising the
	// total.
	//
	// Lifecycle: on RACING entry of round N (via onTransition), kick off a
	// goroutine that builds round N+1's descriptor, sealed seed, id, sampler
	// seed, conditioned+smoothed priors and odds board. The result lands in
	// prebakeReady (cap 1). runOneRound for round N+1 reads from prebakeReady
	// — non-blocking if ready, blocking on the channel if the goroutine is
	// still computing (we want to wait, not redo). The very first round (no
	// prior RACING) finds prebakeInFlight=false and falls back to inline
	// compute as before. A voided round (skips RACING → never triggers
	// prebake) likewise falls back to inline for the round after it.
	//
	// prebakeInFlight (guarded by mu) prevents double-launch when onTransition
	// fires multiple times for the same RACING state, and tells runOneRound
	// whether to block on prebakeReady or compute inline. runCtx is the
	// context Run() was called with — the prebake goroutine inherits it so
	// it exits when the orchestrator stops.
	//
	// Fairness invariant unchanged: ConditionedPriors is a Monte-Carlo
	// estimator over the sealed seed; precomputing it earlier in wall-clock
	// time does not change the priors or the round's commit. The seed is
	// still sealed at prebake time and only revealed at SETTLED.
	prebakeReady    chan *preparedRound
	prebakeInFlight bool
	runCtx          context.Context
}

// preparedRound is a fully-priced round ready for scheduler.RunRound: the
// sealed seed, the id derived from its commit, the sampler seed used to
// drive the MC pricing, the descriptor it was priced under, and the
// resulting odds board. runOneRound consumes one of these in lieu of doing
// the seal+price work itself.
type preparedRound struct {
	desc        sim.RaceDescriptor
	seed        round.SealedSeed
	id          domain.RoundID
	samplerSeed uint64
	board       odds.Board
}

// recentResultsCap is how many finished-round entries the orchestrator keeps
// in memory. Vlad msg 1144 asked for "5 last race results" specifically.
const recentResultsCap = 5

// New builds an Orchestrator. The settler and the bet gateway must share the
// same Store so reserved stakes settle against the right wallets.
func New(cat *markets.Catalog, clock round.Clock, settler *settle.Engine, b *bus.Bus, cfg Config) *Orchestrator {
	o := &Orchestrator{
		cat:       cat,
		scheduler: round.NewScheduler(clock, cfg.Durations),
		clock:     clock,
		settler:   settler,
		b:         b,
		cfg:       cfg,
		// SP9 #115b: cap 1 — at most one round prebaked ahead at any time.
		// Buffered so the prebake goroutine can deposit and exit without
		// waiting for the next runOneRound to arrive.
		prebakeReady: make(chan *preparedRound, 1),
	}
	o.scheduler.Hook = o.onTransition
	// SP9 #115 (Vlad msg 1332 — «начинай следующий цикл через 15 секунд после
	// того как последний шар достиг финиша»): make the RACING dwell match the
	// actual race length instead of a fixed Durations.Racing window. The sim
	// stops emitting timeline frames once allFinished() returns true (or at the
	// 120-virtual-second cap), so the last frame's T is essentially when the
	// last marble crossed the final gate (±courseSampleEvery·dt ≈ 33 ms of
	// sampling slop). RACING ends right at that moment; the configured
	// SettleCooldown + BetweenRounds then provides the 15 s "watch podium"
	// window before the next BettingOpen — those constants live in deploy env
	// (MARBLE_SETTLE_SEC, MARBLE_BETWEEN_SEC) and need to sum to 15 s.
	o.scheduler.RacingDwellOverride = func(r *round.Round) time.Duration {
		if r.Outcome == nil || len(r.Outcome.Timeline) == 0 {
			return 0 // fallback to Durations.Racing
		}
		lastT := r.Outcome.Timeline[len(r.Outcome.Timeline)-1].T
		if lastT <= 0 {
			return 0
		}
		// Add a small render-tail so the client gets one more sample window to
		// draw the finale frame and the podium camera transition can begin from
		// a settled scene, not mid-frame.
		return time.Duration(lastT*float64(time.Second)) + 300*time.Millisecond
	}
	// SP9 — restore the recent-results ring from the persisted round log so the
	// History panel and the per-marble "form" derived from it on the client
	// survive a process restart instead of starting empty (Vlad msg 2004 form
	// feature: a form that resets to blank on every deploy reads as broken).
	o.hydrateRecentResultsFromLog()
	return o
}

// hydrateRecentResultsFromLog seeds recentResults from the persisted round log
// at $MARBLE_ROUND_LOG, newest-first, capped at recentResultsCap. This is a
// pure DISPLAY restore of already-settled, already-public finish orders — it
// never touches the seed, the descriptor's per-round form rating, or
// settlement, so the provably-fair contract is untouched. Best-effort: a
// missing/unreadable/unset log just leaves the ring empty (the prior
// behaviour). Cross-version records are kept: a marble's past finishing
// positions are valid history regardless of which sim version produced them.
func (o *Orchestrator) hydrateRecentResultsFromLog() {
	path := os.Getenv("MARBLE_ROUND_LOG")
	if path == "" {
		return
	}
	records, err := ReadRoundLog(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "round_log: hydrate skipped: %v\n", err)
		return
	}
	// Records are oldest-first; walk newest-first and keep the last cap that
	// carry a usable finish order.
	o.mu.Lock()
	defer o.mu.Unlock()
	for i := len(records) - 1; i >= 0 && len(o.recentResults) < recentResultsCap; i-- {
		r := records[i]
		if len(r.Finish) == 0 {
			continue
		}
		cp := make([]domain.MarbleID, len(r.Finish))
		copy(cp, r.Finish)
		o.recentResults = append(o.recentResults, RecentResult{
			RoundID: r.RoundID, Commit: r.Commit, Finish: cp, StartedAt: r.RacingStartedAt,
		})
	}
}

// Run drives rounds back-to-back until ctx is cancelled.
func (o *Orchestrator) Run(ctx context.Context) error {
	// SP9 #115b: stash the run context so the onTransition hook (called
	// from the scheduler goroutine) can pass a cancellable ctx to the
	// prebake goroutine. Without this, a Stop would leave the priors
	// compute running until it finished naturally — ~8 s of wasted CPU
	// per shutdown.
	o.mu.Lock()
	o.runCtx = ctx
	o.mu.Unlock()
	for {
		select {
		case <-ctx.Done():
			return nil
		default:
		}
		if err := o.runOneRound(ctx); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return nil
		case <-o.clock.After(o.cfg.Durations.BetweenRounds):
		}
	}
}

// runOneRound creates and registers a fresh round (with its odds board) and
// drives it to a terminal state. SP9 #115b: the seal + price work is done
// up-front via the prebake pipeline when possible — see consumePrebake.
func (o *Orchestrator) runOneRound(ctx context.Context) error {
	pre, err := o.consumePrebake(ctx)
	if err != nil {
		return err
	}
	if pre == nil {
		// Cold start (no prior RACING to trigger prebake) or post-Void
		// (the previous round skipped RACING). Compute inline.
		pre, err = o.bakeRound(ctx)
		if err != nil {
			return err
		}
	}

	r, err := round.NewRoundWithSeed(pre.id, pre.desc, pre.seed, o.b)
	if err != nil {
		return fmt.Errorf("new round %s: %w", pre.id, err)
	}

	o.mu.Lock()
	o.current = r
	o.board = pre.board
	o.state = r.State
	o.commit = r.Commit
	o.seed = ""
	o.outcome = nil
	o.course = nil
	// SP9 #132: clear the previous round's dwell so Snapshot falls back to the
	// static Durations.Racing value during BETTING_*; it'll be repopulated when
	// onTransition reaches StateRacing for the new round.
	o.racingDwellMs = 0
	o.mu.Unlock()

	err = o.scheduler.RunRound(ctx, r)

	// Guarantee the in-running ticker is stopped even if the round ended via
	// context cancellation (no terminal transition fired its hook).
	o.mu.Lock()
	o.stopInRunningLocked()
	o.mu.Unlock()
	return err
}

// consumePrebake returns the next round's prebaked priors+board, or nil if
// no prebake was ever started (cold start / post-Void). When a prebake is
// in flight, this BLOCKS on the channel until it lands rather than racing
// to redo the work — the entire point of the pipeline is to wait the last
// ~1 s of overlap instead of paying the full ~8 s sync cost. Returns
// ctx.Err() if the caller cancels mid-wait.
func (o *Orchestrator) consumePrebake(ctx context.Context) (*preparedRound, error) {
	o.mu.Lock()
	inFlight := o.prebakeInFlight
	o.mu.Unlock()
	if !inFlight {
		// Drain any orphan from a previous in-flight that completed after
		// shutdown started, then signal "no prebake available".
		select {
		case <-o.prebakeReady:
		default:
		}
		return nil, nil
	}
	select {
	case pre := <-o.prebakeReady:
		o.mu.Lock()
		o.prebakeInFlight = false
		o.mu.Unlock()
		return pre, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// bakeRound performs the seal + MC pricing inline. Used on the cold-start
// path; identical work otherwise runs in the prebake goroutine.
//
// SP9 #97.1 (Vlad msg 1248, 2026-05-24): the sealed seed is generated FIRST
// so the public round id can be derived from the seed's commit hash. The
// previous `round-%d` scheme reused ids across server restarts (counter
// reset to 1), so a History query keyed by round_id mixed bets from
// different actual races sharing a label. A 12-hex-char commit prefix is
// globally unique (16^12 ≈ 2.8e14, collision-free in practice), never
// reused, and matches the fairness commitment the user already audits
// against (snapshot.commit) — the History label IS the commit.
func (o *Orchestrator) bakeRound(ctx context.Context) (*preparedRound, error) {
	desc := o.cfg.Descriptor()
	// msg 1648/1650: seed must pass the lead-change drama filter (≥
	// TargetLeadChanges(seed) position-based lead changes during the
	// race). Provably-fair preserved — the committed seed still
	// deterministically produces the outcome the verifier can replay.
	seed, err := round.NewSealedSeedFor(desc)
	if err != nil {
		return nil, fmt.Errorf("seal seed: %w", err)
	}
	id := domain.RoundID(seed.Commit()[:12])

	o.mu.Lock()
	o.counter++
	samplerSeed := uint64(o.counter)
	o.mu.Unlock()

	// Honour ctx promptly: ConditionedPriors does not take a context (it's a
	// CPU-bound MC sweep), but if the caller already cancelled there is no
	// point burning ~8 s before checking.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	priors, err := odds.ConditionedPriors(o.cat, desc, o.cfg.OddsN, samplerSeed)
	if err != nil {
		return nil, fmt.Errorf("price round %s: %w", id, err)
	}
	// Blend the noisy MC estimate (N=cfg.OddsN samples is small on the
	// Castle CPU budget) toward each market's structural base rate. Without
	// smoothing, any marble with 0 sample wins prices at MaxOdds, publishing
	// "broken-looking" long shots that ignore the inherent 1/K base chance
	// (Vlad msg 1101). See odds/smoothing.go for the math + rationale.
	priors = odds.SmoothPriors(priors, o.cat, desc.MarbleCount, o.cfg.OddsN)
	board := odds.MakeBoard(priors, o.cfg.Margins)
	return &preparedRound{
		desc:        desc,
		seed:        seed,
		id:          id,
		samplerSeed: samplerSeed,
		board:       board,
	}, nil
}

// startPrebakeLocked launches the next-round prebake if one isn't already in
// flight. Caller holds o.mu. Triggered from onTransition on RACING entry, so
// the ~8 s ConditionedPriors call overlaps the RACING window + SETTLE +
// BETWEEN gap (≥ 40 s on the worst seed) instead of serializing into the
// inter-round dead-time.
func (o *Orchestrator) startPrebakeLocked() {
	if o.prebakeInFlight {
		return
	}
	ctx := o.runCtx
	if ctx == nil {
		// Run() not active (e.g. unit tests that drive onTransition directly
		// without spawning the loop). Nothing consumes a prebake in that
		// path, so skip the goroutine.
		return
	}
	o.prebakeInFlight = true
	go o.prebakeNextRound(ctx)
}

// prebakeNextRound bakes the next round off the critical path and deposits
// it in prebakeReady. On ctx cancellation the result is discarded — channel
// is cap-1 buffered so the send never blocks, but if shutdown raced ahead
// of the send the value just sits there until next process startup wipes
// the orchestrator anyway. The in-flight flag is cleared only by the
// consumer (consumePrebake); a cancelled bake leaves the flag set so we
// don't accidentally start a second one.
func (o *Orchestrator) prebakeNextRound(ctx context.Context) {
	pre, err := o.bakeRound(ctx)
	if err != nil {
		// Cancelled or failed; clear the flag so a later RACING entry can
		// retry (otherwise the orchestrator would be stuck believing a
		// prebake is in flight forever).
		o.mu.Lock()
		o.prebakeInFlight = false
		o.mu.Unlock()
		return
	}
	select {
	case o.prebakeReady <- pre:
		// Consumer will clear prebakeInFlight when it receives.
	case <-ctx.Done():
		// Shutdown raced ahead of the deposit (channel held an older
		// unconsumed value, so the send blocked). Drop this prebake AND
		// clear the in-flight flag so a hypothetical post-cancel consumer
		// sees a consistent "no prebake available" state instead of
		// inFlight=true + empty channel, which would deadlock.
		o.mu.Lock()
		o.prebakeInFlight = false
		o.mu.Unlock()
	}
}

// onTransition runs in the scheduler goroutine after each state change. It
// mirrors the new state for the HTTP layer and settles the round at SETTLED
// (against the outcome) or VOID (refund).
func (o *Orchestrator) onTransition(r *round.Round) {
	// pendingLog is set under the lock when a SETTLED transition has a full
	// record to persist; the append happens after the lock is released so a
	// slow disk cannot wedge the scheduler. Nil when nothing to log.
	var pendingLog *RoundRecord
	// pendingAudit is the snapshot needed to run the SP9 #96 bore-containment
	// audit after the lock is released — staged on the same SETTLED branch
	// that builds pendingLog so they always share the same coherent view of
	// the just-finished round (commit, seed-hex, descriptor, outcome).
	// auditOutcome carries a value copy of *o.outcome captured under the
	// lock, so the audit walks a stable Timeline even if the orchestrator
	// later swaps the pointer for a new round.
	var pendingAudit *boreAuditInput

	o.mu.Lock()
	if o.current == r {
		o.state = r.State
		// Stamp the entry time of the phase we just moved into, so Snapshot can
		// report the authoritative time-until-RACING (Vlad msg 2265). observe()
		// is the scheduler Hook fired once per successful state change, so this
		// is always a genuine phase entry.
		o.phaseStartedAt = o.clock.Now()
		if r.State == round.StateBettingClosed || r.State == round.StateRacing {
			o.outcome = r.Outcome // available from BETTING_CLOSED onward
		}
		if r.State == round.StateBettingOpen || r.State == round.StateBettingClosed || r.State == round.StateRacing {
			// SP9 #110 first published the course at BETTING_CLOSED entry so
			// the pre-race scene wouldn't be a drum hovering over a void.
			//
			// SP9 #120 (Vlad msg 1337 — «в начале цикла трек какое то время
			// не отображается и появляется только спустя примерно 10 секунд»):
			// extend the gate one phase earlier to BETTING_OPEN entry. Before
			// this, the track was missing for the entire 30 s BO window; the
			// client only saw the drum + flags + U-rail above an empty void
			// until BC fired.
			//
			// Fairness analysis: the course geometry IS derived from the
			// sealed seed (DescribeCourseFor at round-creation time), so
			// publishing it during BO exposes course-shape information sooner
			// than before. But the fairness commitment is to the OUTCOME
			// (finish order), not the geometry — to predict the outcome a
			// player would need to run the physics sim, which requires the
			// seed itself for initial marble positions. The seed stays sealed
			// (Reveal() still gates SETTLED+ARCHIVED). The priors-based odds
			// already encode any course-shape advantage (priors are seed-
			// aware MC simulations), so seeing the geometry doesn't give a
			// player edge beyond what the priced odds already reveal. Outcome
			// is published exactly as before — at BC, after bets are locked.
			o.course = r.Course
		}
		if r.State == round.StateSettled || r.State == round.StateArchived {
			if revealed, err := r.Reveal(); err == nil {
				o.seed = revealed
			}
		}
		// SP9 #69 (Vlad msg 1144): on SETTLED, push the just-finished round's
		// outcome into the recent-results ring (newest-first, cap 5) so the
		// next /api/state snapshot exposes it to the History panel. Skip
		// archived re-fires and skip rounds that somehow lack an outcome
		// (defensive — wouldn't have reached SETTLED legitimately).
		if r.State == round.StateSettled && o.outcome != nil && len(o.outcome.Finish) > 0 {
			// SP9 #79: capture the RACING-entry timestamp recorded earlier in
			// this same observe(). racingStartedAt is still the just-settled
			// round's start (no new RACING has begun in the gap between SETTLED
			// and the next round's RACING transition).
			// SP9 #104: pass the full 64-char commit so the History chip can
			// render it without truncation (Vlad msg 1262).
			o.pushRecentResultLocked(string(r.ID), o.commit, o.outcome.Finish, o.racingStartedAt)

			// SP9 #103 (Vlad msg 1260 ball-tunneling image, commit ef93b13e…):
			// stage the persistence record while we still hold the lock and have
			// a coherent view of seed/commit/descriptor/finish/racingStartedAt.
			// The Append call happens below, after Unlock — file I/O must not
			// block the scheduler. We only stage when seed is non-empty (Reveal
			// succeeded just above); on revealfailure the round still settles
			// but is omitted from the audit trail (logged here so an operator
			// can tell the difference between "no entry" and "no settlement").
			if o.seed != "" {
				fin := make([]domain.MarbleID, len(o.outcome.Finish))
				copy(fin, o.outcome.Finish)
				pendingLog = &RoundRecord{
					RoundID:         string(r.ID),
					Commit:          o.commit,
					Seed:            o.seed,
					Descriptor:      r.Descriptor,
					RacingStartedAt: o.racingStartedAt,
					SettledAt:       o.clock.Now(),
					Finish:          fin,
					SimVersion:      o.cfg.SimVersion,
				}
				// SP9 #96: stage the bore-containment audit on the same
				// SETTLED branch. A value copy of *o.outcome under the lock
				// guards against a follow-up round mutating the pointer; the
				// audit goroutine then has a stable Timeline to walk.
				outcomeCopy := *o.outcome
				pendingAudit = &boreAuditInput{
					roundID:    string(r.ID),
					commit:     o.commit,
					seedHex:    o.seed,
					descriptor: r.Descriptor,
					outcome:    outcomeCopy,
				}
			}
		}
		switch r.State {
		case round.StateRacing:
			o.racingStartedAt = o.clock.Now()
			// SP9 #132: mirror RacingDwellOverride's value into the snapshot's
			// race_ms so the client knows the actual RACING window length and
			// scales playback to match. Otherwise the client uses the static
			// Durations.Racing (100s) and the server transitions to SETTLED at
			// outcome-end+300ms (~56s) — leaving the client mid-playback with
			// marbles still on the track. The Race3D scene then snaps to its
			// FINALE_PODIUM state on the SETTLED snap, teleporting the marbles
			// from their mid-race positions to the podium.
			o.racingDwellMs = o.cfg.Durations.Racing.Milliseconds()
			if o.outcome != nil && len(o.outcome.Timeline) > 0 {
				if lastT := o.outcome.Timeline[len(o.outcome.Timeline)-1].T; lastT > 0 {
					o.racingDwellMs = int64(lastT*1000) + 300
				}
			}
			o.startInRunningLocked(r.ID, r.Descriptor, o.outcome)
			// SP9 #115b (task #121): kick off the next-round prebake
			// here, while the current round still has a full RACING +
			// SETTLE + BETWEEN window of breathing room. ~8 s of priors
			// MC sweep fits comfortably inside the ≥40 s remaining wall-
			// clock for even the fastest seed; the next runOneRound
			// finds it ready and skips the inline price call. A voided
			// round (skips RACING) won't trigger this — the round after
			// a void falls back to the inline bake path, taking the
			// pre-#115b ~8 s gap for that one cycle.
			o.startPrebakeLocked()
		case round.StateSettled, round.StateVoid, round.StateArchived:
			o.stopInRunningLocked()
		}
	}
	outcome := o.outcome
	o.mu.Unlock()

	if pendingLog != nil && o.cfg.RoundLog != nil {
		o.cfg.RoundLog.Append(*pendingLog)
	}

	if pendingAudit != nil {
		o.runBoreAudit(*pendingAudit)
	}

	switch r.State {
	case round.StateSettled:
		o.settle(r.ID, outcome)
	case round.StateVoid:
		o.settle(r.ID, nil)
	}
}

// settle applies settlement and reports failures on the bus.
func (o *Orchestrator) settle(roundID domain.RoundID, outcome *sim.Outcome) {
	if _, err := o.settler.SettleRound(context.Background(), roundID, outcome); err != nil {
		o.b.Publish(bus.Event{Kind: EvSettleError, RoundID: roundID, Payload: err.Error()})
	}
}

// pushRecentResultLocked prepends a freshly-finished round to the recent-results
// ring (newest-first) and trims the tail to recentResultsCap. Caller holds mu.
// The Finish slice is copied so a later mutation to the original outcome can't
// retroactively rewrite history. SP9 #79: startedAt is the RACING-entry
// timestamp (zero-value tolerated and rendered as absent on the client).
// SP9 #104: commit is the full 64-char SHA-256 round commit, surfaced via
// /api/state so the History chip can show the unambiguous hex (Vlad msg 1262).
func (o *Orchestrator) pushRecentResultLocked(roundID, commit string, finish []domain.MarbleID, startedAt time.Time) {
	cp := make([]domain.MarbleID, len(finish))
	copy(cp, finish)
	entry := RecentResult{RoundID: roundID, Commit: commit, Finish: cp, StartedAt: startedAt}
	// Prepend (newest first).
	o.recentResults = append([]RecentResult{entry}, o.recentResults...)
	if len(o.recentResults) > recentResultsCap {
		o.recentResults = o.recentResults[:recentResultsCap]
	}
}

// --- in-running ticker ---

// startInRunningLocked launches the in-running ticker for a round entering
// RACING, unless the loop is disabled or the outcome has no timeline to animate.
// The caller holds mu.
func (o *Orchestrator) startInRunningLocked(roundID domain.RoundID, desc sim.RaceDescriptor, outcome *sim.Outcome) {
	o.stopInRunningLocked() // never run two tickers at once
	if o.cfg.InRunningTick <= 0 || outcome == nil || len(outcome.Timeline) == 0 {
		return
	}
	clock := o.cfg.InRunningClock
	if clock == nil {
		clock = round.RealClock{}
	}
	stop := make(chan struct{})
	o.inRunningStop = stop
	go o.runInRunning(roundID, desc, outcome, clock, stop)
}

// stopInRunningLocked stops any active in-running ticker. The caller holds mu.
func (o *Orchestrator) stopInRunningLocked() {
	if o.inRunningStop != nil {
		close(o.inRunningStop)
		o.inRunningStop = nil
	}
}

// runInRunning reprices the in-running board from interpolated marble positions
// each tick and settles the in-running market once virtual time crosses its
// checkpoint. Real elapsed time is mapped onto the timeline's virtual length so
// the board tracks the same playback the frontend animates. It exits when stop
// is closed (RACING ended) or the current round changes underneath it.
func (o *Orchestrator) runInRunning(roundID domain.RoundID, desc sim.RaceDescriptor, outcome *sim.Outcome, clock round.Clock, stop <-chan struct{}) {
	timeline := outcome.Timeline
	virtualLen := sim.TimelineDuration(timeline)
	racing := o.cfg.Durations.Racing
	margin := o.cfg.Margins.For(markets.CheckpointLeaderCode)
	crossVirtual := sim.CheckpointCrossTime(timeline, halfwayPosition(desc))

	var elapsed time.Duration
	settled := false
	for {
		select {
		case <-stop:
			return
		case <-clock.After(o.cfg.InRunningTick):
		}

		elapsed += o.cfg.InRunningTick
		if elapsed > racing {
			elapsed = racing
		}
		virtualT := virtualLen
		if racing > 0 {
			virtualT = virtualLen * elapsed.Seconds() / racing.Seconds()
		}

		positions := sim.PositionsAt(timeline, virtualT)
		live := odds.InRunningBoard(markets.CheckpointLeaderCode, positions, margin, odds.InRunningTemperature)

		o.mu.Lock()
		if o.current == nil || o.current.ID != roundID || o.board == nil {
			o.mu.Unlock()
			return
		}
		for sel, v := range live {
			o.board[sel] = v
		}
		o.mu.Unlock()
		o.b.Publish(bus.Event{Kind: EvInRunning, RoundID: roundID})

		if !settled && virtualT >= crossVirtual {
			settled = true
			if _, err := o.settler.SettleInRunning(context.Background(), roundID, outcome); err != nil {
				o.b.Publish(bus.Event{Kind: EvSettleError, RoundID: roundID, Payload: err.Error()})
			}
		}
	}
}

// halfwayPosition is the track fraction of the in-running market's checkpoint for
// this race, looked up from the certified track; it falls back to 0.5 if the
// track or checkpoint is unknown.
func halfwayPosition(desc sim.RaceDescriptor) float64 {
	if tr, ok := sim.LookupTrack(desc.TrackID, desc.TrackVersion); ok {
		if i := markets.HalfwayCheckpointIndex; i >= 0 && i < len(tr.Checkpoints) {
			return tr.Checkpoints[i].Position
		}
	}
	return 0.5
}

// --- bet.Book implementation ---

// Accepts reports whether roundID is the current round and open for betting.
func (o *Orchestrator) Accepts(roundID domain.RoundID) bool {
	o.mu.RLock()
	defer o.mu.RUnlock()
	return o.current != nil && o.current.ID == roundID && o.state == round.StateBettingOpen
}

// Odds returns the board price for a selection on the current round.
func (o *Orchestrator) Odds(roundID domain.RoundID, sel domain.Selection) (domain.OddsValue, bool) {
	o.mu.RLock()
	defer o.mu.RUnlock()
	if o.current == nil || o.current.ID != roundID {
		return 0, false
	}
	v, ok := o.board[sel]
	return v, ok
}

// CurrentRoundID returns the live round's id, or "" if none.
func (o *Orchestrator) CurrentRoundID() domain.RoundID {
	o.mu.RLock()
	defer o.mu.RUnlock()
	if o.current == nil {
		return ""
	}
	return o.current.ID
}
