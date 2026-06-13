package sim

// TimelineDuration is the virtual length of a race in seconds (the last frame's
// timestamp), or 0 if there is no timeline.
func TimelineDuration(tl []Frame) float64 {
	if len(tl) == 0 {
		return 0
	}
	return tl[len(tl)-1].T
}

// PositionsAt returns the marbles' track fractions at virtual time t by linear
// interpolation between the two surrounding frames, clamped to the timeline's
// ends. The result is a fresh slice (callers may mutate it freely).
func PositionsAt(tl []Frame, t float64) []float64 {
	if len(tl) == 0 {
		return nil
	}
	if t <= tl[0].T {
		return clonePositions(tl[0].Positions)
	}
	last := tl[len(tl)-1]
	if t >= last.T {
		return clonePositions(last.Positions)
	}
	// Find the frame pair [i-1, i] straddling t.
	for i := 1; i < len(tl); i++ {
		if tl[i].T < t {
			continue
		}
		a, b := tl[i-1], tl[i]
		span := b.T - a.T
		if span <= 0 {
			return clonePositions(b.Positions)
		}
		frac := (t - a.T) / span
		out := make([]float64, len(a.Positions))
		for j := range a.Positions {
			out[j] = a.Positions[j] + (b.Positions[j]-a.Positions[j])*frac
		}
		return out
	}
	return clonePositions(last.Positions)
}

// CheckpointCrossTime returns the virtual time at which the leading marble first
// reaches track fraction position — i.e. the first frame where any marble's
// position is at least position. If none reaches it, the last frame's time is
// returned (settlement then coincides with the finish).
func CheckpointCrossTime(tl []Frame, position float64) float64 {
	for _, f := range tl {
		for _, p := range f.Positions {
			if p >= position {
				return f.T
			}
		}
	}
	return TimelineDuration(tl)
}

func clonePositions(p []float64) []float64 {
	out := make([]float64, len(p))
	copy(out, p)
	return out
}
