package sim

// dynamic.go adds time-varying course elements: colliders whose presence and/or
// geometry change with sim time. They are evaluated once per physics substep at
// the current World.Time and resolved alongside the static colliders.
//
// Determinism contract (same as the rest of the sim): every method uses only the
// + - * / sqrt op-set and PIECEWISE-LINEAR time functions (ramps, triangle
// waves, clamps) — never sin/cos/pow — so a dynamic element is bit-identical
// native vs GOOS=js/GOARCH=wasm, keeping the provably-fair outcome reproducible.
//
// Phase B (this file): time-activated nodes — a mine that pops on, and a pop-up
// barrier (the stall-safe trapdoor: it ADDS a deflecting obstacle for a window
// rather than removing floor, so a marble is never dropped into the void).
// Moving / load-coupled nodes (seesaw, platform) and their surface-velocity
// contact response arrive in Phase C; SurfaceVelocity returns zero until then.

// DynamicCollider is a course element whose geometry and/or presence varies with
// sim time t (seconds since the start of the race).
type DynamicCollider interface {
	// Advance lets a load-coupled node update its internal state from the current
	// bodies before this substep is resolved. h is the substep duration. Reads
	// bodies in index order with only the + - * / sqrt op-set, so the evolved
	// state is bit-identical native vs wasm. Time-driven nodes ignore it (no-op).
	Advance(h float64, bodies []Body, radius float64)
	// Snapshot returns the element's collider geometry at time t and whether it
	// is present (active) right now. When absent it contributes no contact.
	Snapshot(t float64) (Collider, bool)
	// SurfaceVelocity returns the velocity of the element's surface at world
	// point p and time t. It is added to the contact response so a moving surface
	// carries a marble. Time-activated-only nodes return the zero vector.
	SurfaceVelocity(t float64, p Vec3) Vec3
	// Render returns the element's renderable state at time t for client playback.
	// This channel is cosmetic — it never feeds Finish/Checkpoints.
	Render(t float64) NodeState
	// Rest returns the node's kind and its collider geometry at rest (tilt/pop/
	// pulse at their neutral state). The renderer builds one static mesh from this
	// and animates it per frame from the Timeline's NodeState channel; like Render
	// it is cosmetic and never feeds the fairness check.
	Rest() (kind string, rest Collider)
	// Clone returns an independent copy so a cloned World steps without aliasing a
	// stateful node. Immutable (value-type) nodes return themselves.
	Clone() DynamicCollider
}

// NodeState is the renderable transform of a dynamic node at one frame, played
// back by the 3D renderer. It is cosmetic (excluded from the fairness check).
// The fields are interpreted per Kind: A/B are the defining endpoints (mine
// centre in A; barrier base-centre in A and top-centre in B), Scale a kind-
// specific size (mine current radius; barrier half-width), and Active whether it
// is currently present.
type NodeState struct {
	Kind   string     `json:"kind"`
	A      [3]float64 `json:"a"`
	B      [3]float64 `json:"b"`
	Scale  float64    `json:"scale"`
	Active bool       `json:"active"`
}

// --- piecewise-linear time helpers (determinism-safe) ---

// clampf clamps x to [lo, hi] using only comparisons.
func clampf(x, lo, hi float64) float64 {
	if x < lo {
		return lo
	}
	if x > hi {
		return hi
	}
	return x
}

// triangle is a unit triangle wave on t with the given period: it ramps 0→1 over
// the first half-period and 1→0 over the second, repeating. Built from only
// + - * / and a floor via integer truncation, so it stays verifier-safe (no trig).
func triangle(t, period float64) float64 {
	if period <= 0 {
		return 0
	}
	phase := t / period
	phase = phase - float64(int64(phase)) // fractional part in [0,1)
	if phase < 0 {
		phase += 1
	}
	if phase < 0.5 {
		return phase * 2
	}
	return (1 - phase) * 2
}

// triSlope is the time-derivative of triangle: a square wave of magnitude
// 2/period that is +2/period while triangle ramps up and -2/period while it
// ramps down. It gives a moving surface its (piecewise-constant) speed without
// trig, so SurfaceVelocity stays verifier-safe.
func triSlope(t, period float64) float64 {
	if period <= 0 {
		return 0
	}
	phase := t / period
	phase = phase - float64(int64(phase))
	if phase < 0 {
		phase += 1
	}
	if phase < 0.5 {
		return 2 / period
	}
	return -2 / period
}

// posMod returns t mod period in [0, period) using only - * / and integer
// truncation (verifier-safe). Sim time is always >= 0, so the result is
// non-negative; period <= 0 yields t unchanged.
func posMod(t, period float64) float64 {
	if period <= 0 {
		return t
	}
	k := float64(int64(t / period))
	r := t - k*period
	if r < 0 {
		r += period
	}
	return r
}

// --- Phase B nodes ---

// Mine pulses periodically: every Period seconds (offset by Phase) it swells
// from a small inert nub to BlastR over BlastDur and recedes, shoving any nearby
// marble outward (the positional push-out plus restitution scatters the field).
// It never removes floor, so it cannot strand a marble; outside the blast it is
// just a small nub on the surface.
type Mine struct {
	Center   Vec3
	NubR     float64 // resting radius (small, inert)
	BlastR   float64 // peak radius during the pop
	Phase    float64 // time offset of the pulse
	Period   float64 // seconds between pulses
	BlastDur float64 // how long each blast lasts (< Period)
}

func (m Mine) radius(t float64) (r float64, blasting bool) {
	local := posMod(t-m.Phase, m.Period)
	if local >= m.BlastDur {
		return m.NubR, false
	}
	// Swell to BlastR at the middle of the blast and recede by its end (a
	// triangle pulse of period BlastDur: 0 → 1 at BlastDur/2 → 0 at BlastDur).
	pulse := triangle(local, m.BlastDur)
	return m.NubR + (m.BlastR-m.NubR)*pulse, true
}

func (m Mine) Snapshot(t float64) (Collider, bool) {
	r, _ := m.radius(t)
	return Sphere{C0: m.Center, R0: r}, true
}

func (m Mine) SurfaceVelocity(t float64, p Vec3) Vec3 { return Vec3{} }

func (m Mine) Advance(h float64, bodies []Body, radius float64) {} // time-driven

func (m Mine) Clone() DynamicCollider { return m } // immutable value

// Rest is the inert nub the mine sits as between blasts; the renderer scales it
// up to the blast radius from the per-frame NodeState.Scale.
func (m Mine) Rest() (string, Collider) {
	return "mine", Sphere{C0: m.Center, R0: m.NubR}
}

func (m Mine) Render(t float64) NodeState {
	r, blasting := m.radius(t)
	return NodeState{
		Kind:   "mine",
		A:      [3]float64{m.Center.X, m.Center.Y, m.Center.Z},
		Scale:  r,
		Active: blasting,
	}
}

// PopBarrier is a stall-safe trapdoor: a thin upright wall box that pops up for
// UpDur out of every Period seconds (offset by Phase), rising from Base toward
// Base+Up*Height. While up it deflects marbles in its lane sideways; it never
// removes floor, and because it retracts every cycle it cannot permanently pen a
// marble. The box is axis-aligned to the local frame (Right, Up, Dir). Spanning
// only part of the lane width leaves a side gap to pass.
type PopBarrier struct {
	Base      Vec3 // centre of the barrier's footprint on the floor
	Right     Vec3 // lane-cross axis (unit)
	Up        Vec3 // rise axis (unit)
	Dir       Vec3 // travel axis (unit)
	HalfWidth float64
	HalfThick float64
	Height    float64
	Phase     float64 // time offset of the pop
	Period    float64 // seconds between pops
	UpDur     float64 // how long it stays up each cycle (< Period)
}

func (b PopBarrier) up(t float64) bool { return posMod(t-b.Phase, b.Period) < b.UpDur }

func (b PopBarrier) Snapshot(t float64) (Collider, bool) {
	if !b.up(t) {
		return Box{}, false
	}
	center := b.Base.Add(b.Up.Scale(b.Height * 0.5))
	return Box{
		Center: center,
		Half:   Vec3{b.HalfWidth, b.Height * 0.5, b.HalfThick},
		Axes:   [3]Vec3{b.Right, b.Up, b.Dir},
	}, true
}

func (b PopBarrier) SurfaceVelocity(t float64, p Vec3) Vec3 { return Vec3{} }

func (b PopBarrier) Advance(h float64, bodies []Body, radius float64) {} // time-driven

func (b PopBarrier) Clone() DynamicCollider { return b } // immutable value

// Rest is the barrier at full height (its risen extent); the renderer toggles or
// slides it from the per-frame NodeState (Active + base/top endpoints).
func (b PopBarrier) Rest() (string, Collider) {
	center := b.Base.Add(b.Up.Scale(b.Height * 0.5))
	return "barrier", Box{
		Center: center,
		Half:   Vec3{b.HalfWidth, b.Height * 0.5, b.HalfThick},
		Axes:   [3]Vec3{b.Right, b.Up, b.Dir},
	}
}

func (b PopBarrier) Render(t float64) NodeState {
	top := b.Base.Add(b.Up.Scale(b.Height))
	return NodeState{
		Kind:   "barrier",
		A:      [3]float64{b.Base.X, b.Base.Y, b.Base.Z},
		B:      [3]float64{top.X, top.Y, top.Z},
		Scale:  b.HalfWidth,
		Active: b.up(t),
	}
}

// --- Phase C nodes (moving / load-coupled) ---

// MovePlatform is a flat floor panel that slides back and forth along Axis on a
// triangle wave, riding just above a solid catch-floor. Its surface velocity is
// fed into the contact response, so a marble resting on it is carried sideways.
// Because the catch-floor is always underneath (and the lane walls contain the
// run), a marble swept off the panel edge simply lands on the floor below and
// keeps going — like the Phase B nodes it ADDS motion without removing floor, so
// it cannot strand a marble. Time-driven and stateless (Advance is a no-op).
type MovePlatform struct {
	Center0   Vec3    // rest centre of the panel's top surface
	Axis      Vec3    // slide axis (unit, lateral)
	Right     Vec3    // panel width axis (unit)
	Up        Vec3    // panel up axis (unit)
	Dir       Vec3    // panel travel axis (unit)
	HalfWidth float64 // half-extent along Right
	HalfThick float64 // half-extent along Up
	HalfLen   float64 // half-extent along Dir
	Amp       float64 // slide half-throw along Axis
	Phase     float64 // time offset of the slide
	Period    float64 // seconds per full back-and-forth
}

// offset is the panel's signed displacement along Axis at time t, a triangle
// oscillation in [-Amp, Amp].
func (p MovePlatform) offset(t float64) float64 {
	return (triangle(t-p.Phase, p.Period)*2 - 1) * p.Amp
}

func (p MovePlatform) center(t float64) Vec3 {
	return p.Center0.Add(p.Axis.Scale(p.offset(t)))
}

func (p MovePlatform) Snapshot(t float64) (Collider, bool) {
	// Box centred half a thickness below the top surface, like a floor box.
	floorC := p.center(t).Sub(p.Up.Scale(p.HalfThick))
	return Box{
		Center: floorC,
		Half:   Vec3{p.HalfWidth, p.HalfThick, p.HalfLen},
		Axes:   [3]Vec3{p.Right, p.Up, p.Dir},
	}, true
}

// SurfaceVelocity is the time-derivative of center along Axis: piecewise-constant
// (square wave) of magnitude 2·Amp·(2/Period), independent of the contact point.
func (p MovePlatform) SurfaceVelocity(t float64, _ Vec3) Vec3 {
	return p.Axis.Scale(p.Amp * 2 * triSlope(t-p.Phase, p.Period))
}

func (p MovePlatform) Advance(h float64, bodies []Body, radius float64) {} // time-driven

func (p MovePlatform) Clone() DynamicCollider { return p } // immutable value

// Rest is the panel at its rest centre (zero slide offset); the renderer slides
// it along the per-frame NodeState centre (A) on the slide axis (B).
func (p MovePlatform) Rest() (string, Collider) {
	floorC := p.Center0.Sub(p.Up.Scale(p.HalfThick))
	return "platform", Box{
		Center: floorC,
		Half:   Vec3{p.HalfWidth, p.HalfThick, p.HalfLen},
		Axes:   [3]Vec3{p.Right, p.Up, p.Dir},
	}
}

func (p MovePlatform) Render(t float64) NodeState {
	c := p.center(t)
	return NodeState{
		Kind:   "platform",
		A:      [3]float64{c.X, c.Y, c.Z},
		B:      [3]float64{p.Axis.X, p.Axis.Y, p.Axis.Z}, // slide axis for the renderer
		Scale:  p.HalfWidth,
		Active: true,
	}
}

// Seesaw is a load-coupled springboard: a board hinged at its UPHILL edge (Pivot,
// sitting at the catch-floor surface) and extending downhill along Dir. At rest
// the board follows the course slope, so marbles roll onto it seamlessly; the
// weight of marbles riding it bends the free (downhill) end DOWN — it "rotates
// under the weight of the marbles" — steepening their descent, and a restoring
// spring re-levels it for the next pack. Hinging at the uphill edge (rather than
// the centre) is what keeps it stall-safe: the hinge never rises, so the board
// can never form an uphill-facing wall that dams the field — unlike a centre-
// pivoted plank, which does (measured: 0/40 finish). The board only ever steepens
// (tilt >= 0) and always has the catch-floor beneath it, so a marble carried off
// the dipped end lands on the floor and continues. The tilted board box is built
// with normalize + cross (no trig), so it stays verifier-safe.
type Seesaw struct {
	Pivot     Vec3    // uphill-edge hinge, on the catch-floor surface
	Right     Vec3    // hinge axis (cross-lane, unit) — fixed
	Up        Vec3    // up at rest (unit)
	Dir       Vec3    // downhill travel axis at rest (unit)
	Length    float64 // board length from the hinge, along Dir
	HalfWidth float64 // board half-width along Right
	HalfThick float64 // board half-thickness along Up
	MaxTilt   float64 // bound on the (non-negative) tilt scalar
	Stiffness float64 // restoring pull back to the rest slope
	Damping   float64 // tilt-velocity damping
	LoadGain  float64 // tilt drive per unit normalized marble lever

	tilt    float64 // >= 0: how far the free end is bent below the rest slope
	tiltVel float64
}

// boardAxes returns the board's current orthonormal basis. The forward axis bends
// further toward -Up as tilt grows (no trig); since Right ⟂ both Dir and Up, the
// tilted forward stays exactly perpendicular to the fixed hinge axis Right.
func (s *Seesaw) boardAxes() (right, up, fwd Vec3) {
	fwd = s.Dir.Sub(s.Up.Scale(s.tilt)).Normalize()
	up = fwd.Cross(s.Right).Normalize()
	return s.Right, up, fwd
}

// Advance bends the board under the current marble load. It sums each riding
// marble's lever (distance downhill from the hinge along Dir, always >= 0), then
// integrates a spring-damper toward the rest slope driven by that load, clamped
// to [0, MaxTilt]. Bodies are read in index order with only + - * / sqrt, so the
// evolved tilt is bit-identical native vs wasm.
func (s *Seesaw) Advance(h float64, bodies []Body, radius float64) {
	// Generous vertical band so a marble on the bent-down free end still counts.
	loBand := -(s.Length*s.MaxTilt + 2*radius + 2*s.HalfThick)
	hiBand := 2*radius + 2*s.HalfThick
	load := 0.0
	for i := range bodies {
		rel := bodies[i].Pos.Sub(s.Pivot)
		lever := rel.Dot(s.Dir)
		if lever < 0 || lever > s.Length {
			continue
		}
		alongRight := rel.Dot(s.Right)
		if alongRight < -s.HalfWidth || alongRight > s.HalfWidth {
			continue
		}
		alongUp := rel.Dot(s.Up)
		if alongUp < loBand || alongUp > hiBand {
			continue
		}
		load += lever
	}
	// Spring-damper toward the rest slope, driven by the normalized load.
	acc := s.LoadGain*(load/s.Length) - s.Stiffness*s.tilt - s.Damping*s.tiltVel
	s.tiltVel += acc * h
	s.tilt += s.tiltVel * h
	if s.tilt < 0 {
		s.tilt = 0
		if s.tiltVel < 0 {
			s.tiltVel = 0
		}
	} else if s.tilt > s.MaxTilt {
		s.tilt = s.MaxTilt
		if s.tiltVel > 0 {
			s.tiltVel = 0
		}
	}
}

func (s *Seesaw) Snapshot(t float64) (Collider, bool) {
	right, up, fwd := s.boardAxes()
	return Box{
		Center: s.Pivot.Add(fwd.Scale(s.Length * 0.5)),
		Half:   Vec3{s.HalfWidth, s.HalfThick, s.Length * 0.5},
		Axes:   [3]Vec3{right, up, fwd},
	}, true
}

// SurfaceVelocity is the velocity of the bending surface at p: a point at lever d
// downhill of the hinge moves vertically at -tiltVel·d (the free end descends as
// tilt grows), carrying a riding marble down with the board.
func (s *Seesaw) SurfaceVelocity(t float64, p Vec3) Vec3 {
	lever := p.Sub(s.Pivot).Dot(s.Dir)
	return s.Up.Scale(-s.tiltVel * lever)
}

func (s *Seesaw) Clone() DynamicCollider {
	c := *s
	return &c
}

// Rest is the board following the course slope at zero tilt; the renderer bends
// it down from the per-frame NodeState (hinge A, free end B).
func (s *Seesaw) Rest() (string, Collider) {
	return "seesaw", Box{
		Center: s.Pivot.Add(s.Dir.Scale(s.Length * 0.5)),
		Half:   Vec3{s.HalfWidth, s.HalfThick, s.Length * 0.5},
		Axes:   [3]Vec3{s.Right, s.Up, s.Dir},
	}
}

func (s *Seesaw) Render(t float64) NodeState {
	_, _, fwd := s.boardAxes()
	free := s.Pivot.Add(fwd.Scale(s.Length))
	return NodeState{
		Kind:   "seesaw",
		A:      [3]float64{s.Pivot.X, s.Pivot.Y, s.Pivot.Z}, // hinge
		B:      [3]float64{free.X, free.Y, free.Z},          // free end
		Scale:  s.HalfWidth,
		Active: true,
	}
}
