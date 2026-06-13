package sim

import (
	"sort"

	"github.com/vt/marble-race-betting/internal/domain"
)

// Centerline is a polyline through the course used to turn a marble's 3D
// position into a scalar progress fraction in [0,1] (nearest-point arc length /
// total length). This is the bridge from the 3D sim back to the existing
// ranking/checkpoint authority.
type Centerline struct {
	pts   []Vec3
	cum   []float64 // cum[i] = arc length from pts[0] to pts[i]
	total float64
}

// NewCenterline precomputes cumulative arc lengths along the polyline.
func NewCenterline(pts []Vec3) Centerline {
	cl := Centerline{pts: pts, cum: make([]float64, len(pts))}
	for i := 1; i < len(pts); i++ {
		cl.cum[i] = cl.cum[i-1] + pts[i].Sub(pts[i-1]).Len()
	}
	if n := len(pts); n > 0 {
		cl.total = cl.cum[n-1]
	}
	return cl
}

// Length returns the total arc length of the polyline.
func (cl Centerline) Length() float64 { return cl.total }

// Progress returns the arc-length fraction [0,1] of the point on the polyline
// nearest to p. On ties the earliest segment wins (deterministic).
func (cl Centerline) Progress(p Vec3) float64 {
	if cl.total == 0 || len(cl.pts) < 2 {
		return 0
	}
	bestDistSq := -1.0
	bestArc := 0.0
	for i := 0; i+1 < len(cl.pts); i++ {
		a, b := cl.pts[i], cl.pts[i+1]
		ab := b.Sub(a)
		segLen := ab.Len()
		var t float64
		if lenSq := ab.LenSq(); lenSq > 0 {
			t = clamp(p.Sub(a).Dot(ab)/lenSq, 0, 1)
		}
		foot := a.Add(ab.Scale(t))
		distSq := p.DistSq(foot)
		if bestDistSq < 0 || distSq < bestDistSq {
			bestDistSq = distSq
			bestArc = cl.cum[i] + t*segLen
		}
	}
	return bestArc / cl.total
}

// TangentAt returns the unit direction of the polyline segment nearest to p
// (the local "downhill" / forward direction). Returns the zero vector for a
// degenerate centerline.
func (cl Centerline) TangentAt(p Vec3) Vec3 {
	if len(cl.pts) < 2 {
		return Vec3{}
	}
	bestDistSq := -1.0
	best := Vec3{}
	for i := 0; i+1 < len(cl.pts); i++ {
		a, b := cl.pts[i], cl.pts[i+1]
		ab := b.Sub(a)
		var t float64
		if lenSq := ab.LenSq(); lenSq > 0 {
			t = clamp(p.Sub(a).Dot(ab)/lenSq, 0, 1)
		}
		foot := a.Add(ab.Scale(t))
		if distSq := p.DistSq(foot); bestDistSq < 0 || distSq < bestDistSq {
			bestDistSq = distSq
			best = ab.Normalize()
		}
	}
	return best
}

// gateTracker records, for a set of ascending progress thresholds, the order in
// which marbles first reach each gate. It tracks each marble's maximum progress
// so transient backtracking (a marble knocked backward) never un-crosses a gate.
//
// Determinism contract: within a single update, crossings are emitted sorted by
// (gate index, progress desc, MarbleID asc) — the same rule as the 1D sim.
type gateTracker struct {
	thresholds []float64
	maxProg    []float64
	next       []int
	order      [][]domain.MarbleID
}

func newGateTracker(thresholds []float64, n int) *gateTracker {
	return &gateTracker{
		thresholds: thresholds,
		maxProg:    make([]float64, n),
		next:       make([]int, n),
		order:      make([][]domain.MarbleID, len(thresholds)),
	}
}

// update advances each marble's max progress and records any newly-crossed gates.
func (g *gateTracker) update(prog []float64) {
	var crossings []crossing
	for i := range prog {
		if prog[i] > g.maxProg[i] {
			g.maxProg[i] = prog[i]
		}
		for g.next[i] < len(g.thresholds) && g.maxProg[i] >= g.thresholds[g.next[i]] {
			crossings = append(crossings, crossing{cp: g.next[i], marble: domain.MarbleID(i + 1), pos: g.maxProg[i]})
			g.next[i]++
		}
	}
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
		g.order[c.cp] = append(g.order[c.cp], c.marble)
	}
}
