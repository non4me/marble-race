package sim

import (
	"fmt"
	"sort"

	"github.com/vt/marble-race-betting/internal/domain"
)

// Determinism contract (changing any constant here changes every outcome and
// requires a track_version bump):
//   - dt is a fixed 1/stepHz virtual-second tick.
//   - Per step, marbles are processed in ascending MarbleID order, each drawing
//     exactly one Float64 from the RNG.
//   - Per marble: momentum = momentum*MomentumDecay + (2*r-1)*MomentumKick,
//     velocity = BaseSpeed + FormScale*Form + momentum, floored at 0.
//   - Checkpoint crossings detected after the position update; ties within a
//     step are ordered by (position desc, MarbleID asc).
const (
	stepHz      = 240 // simulation ticks per virtual second
	dt          = 1.0 / float64(stepHz)
	sampleEvery = 12           // emit one timeline frame every N steps (20 Hz)
	maxSteps    = stepHz * 120 // 2-minute virtual-time guard
)

// crossing records a single marble passing a single checkpoint within a step.
type crossing struct {
	cp     int
	marble domain.MarbleID
	pos    float64
}

// Simulate deterministically runs a race and returns its Outcome. It is pure:
// no clocks, no IO, no global state. The same descriptor + seed always yields a
// byte-identical Outcome.
func Simulate(desc RaceDescriptor, seed domain.Seed) (Outcome, error) {
	track, ok := LookupTrack(desc.TrackID, desc.TrackVersion)
	if !ok {
		return Outcome{}, fmt.Errorf("unknown track %s@%s", desc.TrackID, desc.TrackVersion)
	}
	n := desc.MarbleCount
	if n < 2 {
		return Outcome{}, fmt.Errorf("marble_count must be >= 2, got %d", n)
	}
	if len(desc.Forms) != n {
		return Outcome{}, fmt.Errorf("forms length %d != marble_count %d", len(desc.Forms), n)
	}

	numCP := len(track.Checkpoints)
	thresholds := make([]float64, numCP)
	for i, cp := range track.Checkpoints {
		thresholds[i] = cp.Position * track.Length
	}

	rng := NewRNG(seed)

	pos := make([]float64, n)      // distance travelled, index 0 == MarbleID 1
	momentum := make([]float64, n) // AR(1) streak term, index 0 == MarbleID 1
	nextCP := make([]int, n)       // index of the next checkpoint each marble will cross
	cpOrder := make([][]domain.MarbleID, numCP)

	timeline := make([]Frame, 0, maxSteps/sampleEvery+1)

	finishedCount := 0
	for step := 0; step < maxSteps && finishedCount < n; step++ {
		var crossings []crossing
		for i := 0; i < n; i++ {
			r := rng.Float64()
			// Every marble draws exactly one value per step, even after
			// finishing, so the RNG consumption order never depends on race
			// state — a hard requirement for the verifier to reproduce it.
			if nextCP[i] >= numCP {
				continue
			}
			momentum[i] = momentum[i]*track.MomentumDecay + (2*r-1)*track.MomentumKick
			vel := track.BaseSpeed + track.FormScale*float64(desc.Forms[i]) + momentum[i]
			if vel < 0 {
				vel = 0
			}
			pos[i] += vel * dt
			for nextCP[i] < numCP && pos[i] >= thresholds[nextCP[i]] {
				crossings = append(crossings, crossing{cp: nextCP[i], marble: domain.MarbleID(i + 1), pos: pos[i]})
				nextCP[i]++
				if nextCP[i] == numCP {
					finishedCount++
				}
			}
		}
		// Order crossings deterministically and record them.
		sort.Slice(crossings, func(a, b int) bool {
			if crossings[a].cp != crossings[b].cp {
				return crossings[a].cp < crossings[b].cp
			}
			if crossings[a].pos != crossings[b].pos {
				return crossings[a].pos > crossings[b].pos
			}
			return crossings[a].marble < crossings[b].marble
		})
		for _, c := range crossings {
			cpOrder[c.cp] = append(cpOrder[c.cp], c.marble)
		}

		if step%sampleEvery == 0 {
			timeline = append(timeline, frameAt(float64(step)*dt, pos, track.Length))
		}
	}

	// Guard tripped: classify any marbles that never finished by current
	// position so Finish is always a full permutation of 1..N.
	if finishedCount < n {
		var rest []crossing
		for i := 0; i < n; i++ {
			if nextCP[i] < numCP {
				rest = append(rest, crossing{cp: numCP - 1, marble: domain.MarbleID(i + 1), pos: pos[i]})
			}
		}
		sort.Slice(rest, func(a, b int) bool {
			if rest[a].pos != rest[b].pos {
				return rest[a].pos > rest[b].pos
			}
			return rest[a].marble < rest[b].marble
		})
		for _, c := range rest {
			cpOrder[numCP-1] = append(cpOrder[numCP-1], c.marble)
		}
	}

	return Outcome{
		Finish:      cpOrder[numCP-1],
		Checkpoints: cpOrder,
		Timeline:    timeline,
	}, nil
}

// frameAt builds a playback Frame, converting distances to track fractions
// capped at 1.0.
func frameAt(t float64, pos []float64, length float64) Frame {
	fr := Frame{T: t, Positions: make([]float64, len(pos))}
	for i, p := range pos {
		f := p / length
		if f > 1 {
			f = 1
		}
		fr.Positions[i] = f
	}
	return fr
}
