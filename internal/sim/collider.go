package sim

// Collider is a static world primitive a marble (a sphere of radius r centred
// at center) can rest on or bounce off.
//
// Contact reports whether the sphere penetrates the primitive. When it does it
// returns (normal, depth, true) where:
//   - normal is a unit vector pointing OUT of the surface toward the sphere
//     centre (the direction to push the sphere to separate it);
//   - depth > 0 is the penetration distance along that normal.
//
// When there is no penetration it returns (Vec3{}, 0, false).
//
// Determinism contract: implementations use only +, -, *, /, comparisons and
// math.Sqrt (via Vec3) so they are bit-identical native vs wasm. No
// transcendental functions.
type Collider interface {
	Contact(center Vec3, r float64) (Vec3, float64, bool)
}

// Plane is the half-space below the plane N·x = D, with N a unit normal
// pointing into the allowed region (e.g. {0,1,0},0 is the ground plane y=0).
type Plane struct {
	N Vec3
	D float64
}

func (p Plane) Contact(center Vec3, r float64) (Vec3, float64, bool) {
	signed := p.N.Dot(center) - p.D // distance from centre to the plane along N
	depth := r - signed
	if depth <= 0 {
		return Vec3{}, 0, false
	}
	return p.N, depth, true
}

// Sphere is a static spherical obstacle (a bumper) centred at C0 with radius R0.
type Sphere struct {
	C0 Vec3
	R0 float64
}

func (s Sphere) Contact(center Vec3, r float64) (Vec3, float64, bool) {
	return sphereContact(center, r, s.C0, s.R0)
}

// Capsule is a swept sphere: every point within R0 of the segment A→B. Models
// rails, rounded ramps and pipe walls.
type Capsule struct {
	A, B Vec3
	R0   float64
}

func (c Capsule) Contact(center Vec3, r float64) (Vec3, float64, bool) {
	near := closestOnSegment(center, c.A, c.B)
	return sphereContact(center, r, near, c.R0)
}

// Tube is the inside of an OPEN-ENDED cylinder: a marble is free anywhere within
// R0 of the infinite line through A→B, and is pushed back INWARD (toward the
// axis) the instant its surface reaches that inner radius — but ONLY while it
// projects within the segment span [A,B]. The ends are open (no caps): a marble
// flows straight out of one tube's mouth and into the next.
//
// This open-mouth design is essential and is the crucial difference from a
// Capsule. An inverse cylinder WITH rounded caps would, past an endpoint, behave
// as a concave sphere of radius R0 centred on that joint, shoving any marble more
// than R0−r past the joint back toward it. Since consecutive course segments
// point in different directions, every joint would become a trap that pins the
// whole field (measured: 100% of seeds stalled). With open mouths the bore only
// constrains the marble laterally, never along the track, so the field flows.
//
// Containment across the seam at a kink is preserved by overlapping the spans of
// adjacent tubes (see courseBuilder.addTube): on-track marbles run near the axis
// (deep inside the bore) where the seam is irrelevant, and a marble flung outward
// is always mid-span of some segment, where the lateral wall is fully active.
type Tube struct {
	A, B Vec3
	R0   float64 // inner (bore) radius
}

func (t Tube) Contact(center Vec3, r float64) (Vec3, float64, bool) {
	ab := t.B.Sub(t.A)
	lenSq := ab.LenSq()
	if lenSq == 0 {
		return Vec3{}, 0, false // degenerate segment: no wall
	}
	// Projection parameter of the marble centre onto the axis. Open ends: outside
	// [0,1] there is no wall, so the marble passes freely into the next segment.
	tParam := center.Sub(t.A).Dot(ab) / lenSq
	if tParam < 0 || tParam > 1 {
		return Vec3{}, 0, false
	}
	foot := t.A.Add(ab.Scale(tParam)) // perpendicular foot on the axis
	delta := center.Sub(foot)         // outward, from the axis toward the marble centre
	dist := delta.Len()
	// The marble's outermost surface sits dist+r from the axis; it touches the
	// bore wall once that reaches R0.
	depth := dist + r - t.R0
	if depth <= 0 {
		return Vec3{}, 0, false
	}
	if dist == 0 {
		// Dead on the axis but already over radius (only if R0 < r): no stable
		// inward direction, so push along world-up. This never arises for a bore
		// wider than a marble.
		return Vec3{0, 1, 0}, depth, true
	}
	// Normal points INWARD (toward the axis) to shove the marble back into the bore.
	return delta.Scale(-1 / dist), depth, true
}

// Box is an oriented bounding box (OBB) centred at Center with half-extents Half
// along the orthonormal Axes. Models ramps, walls and platforms.
type Box struct {
	Center Vec3
	Half   Vec3
	Axes   [3]Vec3
}

func (b Box) Contact(center Vec3, r float64) (Vec3, float64, bool) {
	// Closest point on the box to the sphere centre: clamp the centre's
	// coordinates in the box's local frame to the half-extents.
	d := center.Sub(b.Center)
	local := [3]float64{d.Dot(b.Axes[0]), d.Dot(b.Axes[1]), d.Dot(b.Axes[2])}
	half := [3]float64{b.Half.X, b.Half.Y, b.Half.Z}
	closest := b.Center
	for i := 0; i < 3; i++ {
		c := clamp(local[i], -half[i], half[i])
		closest = closest.Add(b.Axes[i].Scale(c))
	}
	delta := center.Sub(closest)
	distSq := delta.LenSq()
	if distSq >= r*r {
		return Vec3{}, 0, false
	}
	dist := delta.Len()
	if dist == 0 {
		// Centre is inside the box: push out along the axis of least
		// penetration so the normal is well-defined.
		return boxInsideNormal(local, half, b.Axes), r, true
	}
	return delta.Scale(1 / dist), r - dist, true
}

// sphereContact resolves a moving sphere (center, r) against a static sphere
// (c0, r0): contact when the centres are closer than r+r0.
func sphereContact(center Vec3, r float64, c0 Vec3, r0 float64) (Vec3, float64, bool) {
	delta := center.Sub(c0)
	sum := r + r0
	if delta.LenSq() >= sum*sum {
		return Vec3{}, 0, false
	}
	dist := delta.Len()
	if dist == 0 {
		// Coincident centres: pick an arbitrary stable normal.
		return Vec3{0, 1, 0}, sum, true
	}
	return delta.Scale(1 / dist), sum - dist, true
}

// closestOnSegment returns the point on segment A→B nearest to p.
func closestOnSegment(p, a, b Vec3) Vec3 {
	ab := b.Sub(a)
	lenSq := ab.LenSq()
	if lenSq == 0 {
		return a
	}
	t := clamp(p.Sub(a).Dot(ab)/lenSq, 0, 1)
	return a.Add(ab.Scale(t))
}

// boxInsideNormal picks the outward axis of least penetration when the sphere
// centre is inside the box.
func boxInsideNormal(local [3]float64, half [3]float64, axes [3]Vec3) Vec3 {
	bestAxis, bestPen, bestSign := 0, half[0]-abs(local[0]), sign(local[0])
	for i := 1; i < 3; i++ {
		pen := half[i] - abs(local[i])
		if pen < bestPen {
			bestAxis, bestPen, bestSign = i, pen, sign(local[i])
		}
	}
	return axes[bestAxis].Scale(bestSign)
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

func sign(v float64) float64 {
	if v < 0 {
		return -1
	}
	return 1
}
