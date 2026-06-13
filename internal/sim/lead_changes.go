package sim

import "github.com/vt/marble-race-betting/internal/domain"

// CountLeadChanges counts position-based leader changes across the race
// timeline (Vlad msg 1648/1650). The "leader" at a frame is the marble
// with the largest progress value. To filter out millisecond flicker
// when two marbles are neck-and-neck, a candidate new leader is only
// promoted to a confirmed change after it has held the top spot for at
// least stableDur virtual seconds — short overtakes that immediately
// revert don't count.
//
// Pure: same Outcome always yields the same count.
func CountLeadChanges(out Outcome) int {
	const stableDur = 0.5 // virtual seconds the new leader must hold
	if len(out.Timeline) == 0 {
		return 0
	}
	leaderAt := func(i int) int {
		pos := out.Timeline[i].Positions
		if len(pos) == 0 {
			return -1
		}
		idx := 0
		for j := 1; j < len(pos); j++ {
			if pos[j] > pos[idx] {
				idx = j
			}
		}
		return idx
	}
	confirmed := leaderAt(0)
	candidate := confirmed
	candidateStart := out.Timeline[0].T
	changes := 0
	for i := 1; i < len(out.Timeline); i++ {
		cur := leaderAt(i)
		if cur == candidate {
			if cur != confirmed && out.Timeline[i].T-candidateStart >= stableDur {
				changes++
				confirmed = cur
			}
			continue
		}
		candidate = cur
		candidateStart = out.Timeline[i].T
	}
	return changes
}

// TargetLeadChanges returns the per-race lead-change target derived
// deterministically from the seed. Range: [1, 5]. Anyone holding the
// revealed seed can verify the chosen target matches the count produced
// by the simulation.
func TargetLeadChanges(seed domain.Seed) int {
	if len(seed.ServerSeed) == 0 {
		return 1
	}
	return int(seed.ServerSeed[0])%5 + 1
}
