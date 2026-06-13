package sim

// describe.go converts a Course into a JSON-friendly description for the
// renderer. Geometry stays single-sourced: the same Course that drives the
// physics is the one a client draws, so the two can never drift.

// ColliderDesc is the JSON description of one collider. Only the fields relevant
// to its Kind are populated; the renderer switches on Kind.
type ColliderDesc struct {
	Kind   string        `json:"kind"`             // plane | box | sphere | capsule | tube
	N      [3]float64    `json:"n,omitempty"`      // plane normal
	D      float64       `json:"d,omitempty"`      // plane offset
	Center [3]float64    `json:"center,omitempty"` // box/sphere centre
	Half   [3]float64    `json:"half,omitempty"`   // box half-extents
	Axes   [3][3]float64 `json:"axes,omitempty"`   // box orthonormal axes
	R      float64       `json:"r,omitempty"`      // sphere/capsule radius
	A      [3]float64    `json:"a,omitempty"`      // capsule segment start
	B      [3]float64    `json:"b,omitempty"`      // capsule segment end
}

// NodeDesc is the JSON description of one dynamic (time-varying) course node: its
// kind and its collider geometry at rest. The renderer builds one static mesh
// from this and animates it per frame from the Timeline's NodeState channel.
type NodeDesc struct {
	Kind     string       `json:"kind"`     // mine | barrier | platform | seesaw
	Collider ColliderDesc `json:"collider"` // rest geometry to build the mesh from
}

// CourseDesc is the JSON shape served by GET /api/course: enough geometry for a
// renderer to draw the static course. Derived purely from a Course.
type CourseDesc struct {
	Gravity    [3]float64     `json:"gravity"`
	Centerline [][3]float64   `json:"centerline"`
	Gates      []float64      `json:"gates"`
	Spawns     [][3]float64   `json:"spawns"`
	Colliders  []ColliderDesc `json:"colliders"`
	Nodes      []NodeDesc     `json:"nodes,omitempty"`
	// Radius is the EFFECTIVE marble radius the sim runs this course at (the
	// course's own Radius, or the engine default when unset). The renderer sizes
	// its marble spheres from this so the drawn ball matches the simulated one —
	// vertical@v4's doubled r=0.8 ball renders large without the client hardcoding
	// a value that could drift from the sim.
	Radius float64 `json:"radius"`
	// SpawnPerm is the seed-derived Fisher-Yates permutation that
	// simulate3d.go applies when course.RandomizeSpawns is true: race
	// marble i starts at course.Spawns[perm[i]]. Exposed so the JS drum
	// dispense can land ball i at the SAME lateral slot the race
	// playback will place race marble i at — preventing the dispense-
	// vs-race start position mismatch (Vlad msg 1878). Identity (i->i)
	// when RandomizeSpawns is off; omitted for non-3D courses.
	SpawnPerm []int `json:"spawn_perm,omitempty"`
}

func v3(v Vec3) [3]float64 { return [3]float64{v.X, v.Y, v.Z} }

// Describe converts a Course into its JSON-friendly CourseDesc.
func (c Course) Describe() CourseDesc {
	radius := c.Radius
	if radius == 0 {
		radius = marbleRadius // mirror SimulateCourse's default so render matches sim
	}
	d := CourseDesc{
		Gravity: v3(c.Gravity),
		Gates:   append([]float64(nil), c.Gates...),
		Radius:  radius,
	}
	for _, p := range c.Centerline.pts {
		d.Centerline = append(d.Centerline, v3(p))
	}
	for _, s := range c.Spawns {
		d.Spawns = append(d.Spawns, v3(s))
	}
	for _, col := range c.Colliders {
		d.Colliders = append(d.Colliders, describeCollider(col))
	}
	for _, dc := range c.Dynamics {
		kind, rest := dc.Rest()
		d.Nodes = append(d.Nodes, NodeDesc{Kind: kind, Collider: describeCollider(rest)})
	}
	return d
}

func describeCollider(col Collider) ColliderDesc {
	switch t := col.(type) {
	case Plane:
		return ColliderDesc{Kind: "plane", N: v3(t.N), D: t.D}
	case Box:
		return ColliderDesc{Kind: "box", Center: v3(t.Center), Half: v3(t.Half),
			Axes: [3][3]float64{v3(t.Axes[0]), v3(t.Axes[1]), v3(t.Axes[2])}}
	case Sphere:
		return ColliderDesc{Kind: "sphere", Center: v3(t.C0), R: t.R0}
	case Capsule:
		return ColliderDesc{Kind: "capsule", A: v3(t.A), B: v3(t.B), R: t.R0}
	case Tube:
		// Bore axis A→B with inner radius R: the renderer draws a translucent
		// open-ended cylinder (the glass tube the marbles run inside).
		return ColliderDesc{Kind: "tube", A: v3(t.A), B: v3(t.B), R: t.R0}
	default:
		return ColliderDesc{Kind: "unknown"}
	}
}
