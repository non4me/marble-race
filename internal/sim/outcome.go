package sim

import "github.com/vt/marble-race-betting/internal/domain"

// RaceDescriptor is the immutable definition of a race, fixed at round creation.
// Together with a Seed it fully determines the Outcome.
type RaceDescriptor struct {
	TrackID      string `json:"track_id"`
	TrackVersion string `json:"track_version"`
	MarbleCount  int    `json:"marble_count"`
	Forms        []int  `json:"forms"` // per-marble form rating, index 0 == MarbleID 1
}

// Frame is a sampled snapshot of marble progress at a virtual time, used to
// drive client-side playback. Positions are track fractions in [0,1] and remain
// the authoritative game-logic channel (in-running settlement, checkpoint
// cross-time). Points carries 3D world positions for the physics renderer and
// is purely cosmetic — omitted by the 1D oval sim.
type Frame struct {
	T         float64      `json:"t"`                // virtual seconds since start
	Positions []float64    `json:"positions"`        // index 0 == MarbleID 1, [0,1] progress
	Points    [][3]float64 `json:"points,omitempty"` // 3D world position per marble (renderer)
	// Nodes carries the render state of the course's dynamic elements at this
	// frame (mines popping, barriers rising, seesaws tilting). The renderer plays
	// these back instead of re-simulating, so client visuals can never drift from
	// the authoritative run. Cosmetic — omitted when the course has no dynamics.
	Nodes []NodeState `json:"nodes,omitempty"`
}

// Event is a non-authoritative render cue (sparks, screen-shake, slow-mo)
// emitted by the 3D sim. It is excluded from the provably-fair assertion; the
// verifier checks Finish/Checkpoints only.
type Event struct {
	T      float64         `json:"t"`
	Kind   string          `json:"kind"`
	Marble domain.MarbleID `json:"marble"`
}

// Outcome is the deterministic result of simulating a race. Finish is the
// classification (winner first). Checkpoints[i] is the ranking order observed
// when marbles crossed track Checkpoint i. Timeline is a downsampled playback.
// Events are optional render cues from the 3D sim (cosmetic, not authoritative).
type Outcome struct {
	Finish      []domain.MarbleID   `json:"finish"`
	Checkpoints [][]domain.MarbleID `json:"checkpoints"`
	Timeline    []Frame             `json:"timeline"`
	Events      []Event             `json:"events,omitempty"`
}
