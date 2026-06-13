// SP9 #96 — post-settlement bore-containment audit.
//
// SP9 #103 added per-round seed+commit persistence so any "I saw a ball tunnel
// through the track" complaint can be reproduced byte-for-byte from the
// JSONL log. This file closes the loop on the other side: at SETTLED the
// orchestrator runs sim.AuditOutcomeContainment over the just-finished round,
// pairs any escape with the persisted commit/seed line, and emits a
// structured [BORE-ESCAPE] log entry — so the next time a marble tunnels,
// we know about it immediately and `cmd/mr-replay` can target the exact
// seed without a screenshot+chat-message round trip.
//
// Pure observation. The audit walks outcome.Timeline (already revealed at
// SETTLED), rebuilds the procedural course via sim.AuditOutcomeContainment
// (which itself re-derives `buildCourse(desc, NewRNG(seed))`), and never
// touches the live round, the bet book, or the settle path. Determinism is
// not at risk; the WASM verifier still produces the same Outcome regardless
// of whether the audit ran.

package live

import (
	"log"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/sim"
)

// boreAuditInput is the immutable snapshot the SETTLED branch of
// onTransition stages under the lock so the audit can run after Unlock.
// Holding the lock during the audit would block the scheduler for the
// ~milliseconds the centerline walk takes; staging a value snapshot keeps
// the lock window narrow without exposing the audit to a follow-up round
// mutating the outcome pointer.
type boreAuditInput struct {
	roundID    string
	commit     string
	seedHex    string
	descriptor sim.RaceDescriptor
	outcome    sim.Outcome
}

// runBoreAudit is the orchestrator's settle-time hook that turns a settled
// round into 0..N [BORE-ESCAPE] log lines. It is a method on Orchestrator so
// future test seams (e.g. an in-memory escape sink) can replace stdlib
// log.Printf without changing onTransition. Currently it only emits via the
// shared logger; the production deploy ingests Docker stdout via Loki.
func (o *Orchestrator) runBoreAudit(in boreAuditInput) {
	seed, err := domain.SeedFromHex(in.seedHex)
	if err != nil {
		log.Printf("[BORE-AUDIT] round=%s commit=%s parse_seed_failed: %v",
			in.roundID, in.commit, err)
		return
	}
	escapes, err := sim.AuditOutcomeContainment(in.descriptor, seed, in.outcome)
	if err != nil {
		log.Printf("[BORE-AUDIT] round=%s commit=%s audit_failed: %v",
			in.roundID, in.commit, err)
		return
	}
	if len(escapes) == 0 {
		return // contained — silent in the happy path, alarms are signal.
	}
	// Emit one line per escape sample so log search ("[BORE-ESCAPE]
	// round=<id>") returns every offending frame in order. The marble id is
	// reported 1-based to match the rest of the API (Finish, Forms, History
	// chips); sim.Escape.Marble is the 0-based Frame.Points index.
	for _, e := range escapes {
		log.Printf("[BORE-ESCAPE] round=%s commit=%s track=%s@%s seed=%s frame=%d t=%.2f marble=%d dist=%.2f threshold=%.2f pos=(%.2f,%.2f,%.2f)",
			in.roundID,
			in.commit,
			in.descriptor.TrackID, in.descriptor.TrackVersion,
			in.seedHex,
			e.Frame, e.T, e.Marble+1,
			e.Dist, e.Threshold,
			e.Pos[0], e.Pos[1], e.Pos[2],
		)
	}
	// Emit a single summary line so a structured alert rule can fire on
	// "[BORE-ESCAPE-SUMMARY]" without having to count per-frame lines.
	worst := escapes[0]
	for _, e := range escapes {
		if e.Dist > worst.Dist {
			worst = e
		}
	}
	log.Printf("[BORE-ESCAPE-SUMMARY] round=%s commit=%s track=%s@%s seed=%s samples=%d worst_dist=%.2f worst_marble=%d worst_t=%.2f",
		in.roundID, in.commit,
		in.descriptor.TrackID, in.descriptor.TrackVersion,
		in.seedHex,
		len(escapes), worst.Dist, worst.Marble+1, worst.T,
	)
}
