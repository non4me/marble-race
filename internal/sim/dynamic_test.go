package sim

import "testing"

// triangle must be a proper 0→1→0 wave, used for piecewise-linear node motion.
func TestTriangleWave(t *testing.T) {
	cases := []struct{ t, period, want float64 }{
		{0, 4, 0},
		{1, 4, 0.5},
		{2, 4, 1},
		{3, 4, 0.5},
		{4, 4, 0}, // wraps
		{6, 4, 1}, // periodic
	}
	for _, c := range cases {
		if got := triangle(c.t, c.period); !approx(got, c.want) {
			t.Errorf("triangle(%.1f, %.1f) = %.4f, want %.4f", c.t, c.period, got, c.want)
		}
	}
	if got := triangle(1, 0); got != 0 {
		t.Errorf("triangle with zero period = %.4f, want 0", got)
	}
}

// Mine rests as a small nub between pulses and swells to BlastR mid-blast, every
// Period seconds.
func TestMinePulse(t *testing.T) {
	// Pulse: Period 5, blast for the first 2s of each cycle, Phase 0.
	m := Mine{Center: Vec3{0, 0, 0}, NubR: 0.2, BlastR: 2.0, Phase: 0, Period: 5, BlastDur: 2}

	// Between blasts (local time in [BlastDur, Period)): nub radius, not blasting.
	for _, tt := range []float64{2.0, 4.9, 7.0, 9.9} {
		col, active := m.Snapshot(tt)
		if !active {
			t.Fatalf("t=%.1f: mine should always be present (as a nub)", tt)
		}
		s := col.(Sphere)
		if !approx(s.R0, 0.2) {
			t.Errorf("t=%.1f: nub radius = %.3f, want 0.2", tt, s.R0)
		}
		if m.Render(tt).Active {
			t.Errorf("t=%.1f: mine should not report Active between blasts", tt)
		}
	}

	// Blast peak at local t=1 (BlastDur/2), and again one period later at t=6.
	for _, tt := range []float64{1, 6} {
		col, _ := m.Snapshot(tt)
		if s := col.(Sphere); !approx(s.R0, 2.0) {
			t.Errorf("t=%.1f: peak radius = %.3f, want 2.0", tt, s.R0)
		}
		if !m.Render(tt).Active {
			t.Errorf("t=%.1f: mine should report Active at the blast peak", tt)
		}
	}
}

// PopBarrier is retracted between pops and a correctly-placed upright box while
// up, repeating every Period.
func TestPopBarrierWindow(t *testing.T) {
	b := PopBarrier{
		Base:      Vec3{0, 10, 0},
		Right:     Vec3{1, 0, 0},
		Up:        Vec3{0, 1, 0},
		Dir:       Vec3{0, 0, 1},
		HalfWidth: 2,
		HalfThick: 0.3,
		Height:    3,
		Phase:     0,
		Period:    5,
		UpDur:     2,
	}
	// Up during [0,2) of each cycle, retracted during [2,5).
	if _, active := b.Snapshot(2.0); active {
		t.Error("barrier should be retracted at UpDur")
	}
	if _, active := b.Snapshot(4.9); active {
		t.Error("barrier should be retracted late in the cycle")
	}
	if _, active := b.Snapshot(6.0); !active { // one period later (local=1), back up
		t.Error("barrier should be up again one period later")
	}
	col, active := b.Snapshot(1)
	if !active {
		t.Fatal("barrier should be up early in the cycle")
	}
	box := col.(Box)
	// Centre rises half the height above the base.
	if !approx(box.Center.Y, 11.5) {
		t.Errorf("barrier centre Y = %.3f, want 11.5", box.Center.Y)
	}
	if !approx(box.Half.Y, 1.5) {
		t.Errorf("barrier half-height = %.3f, want 1.5", box.Half.Y)
	}
}

// A barrier popping up in a marble's path must deflect it — the marble must end
// up clear of the barrier box, not tunnel through it. Exercises the dynamic
// contact path in World.Step.
func TestPopBarrierDeflects(t *testing.T) {
	// Flat floor at y=0, a marble sliding in +z toward a barrier at z=5.
	floor := Plane{N: Vec3{0, 1, 0}, D: 0}
	barrier := PopBarrier{
		Base:      Vec3{0, 0, 5},
		Right:     Vec3{1, 0, 0},
		Up:        Vec3{0, 1, 0},
		Dir:       Vec3{0, 0, 1},
		HalfWidth: 3,
		HalfThick: 0.3,
		Height:    2,
		Phase:     0,
		Period:    100,
		UpDur:     100, // up for the whole test
	}
	w := &World{
		Gravity:     Vec3{0, -9.8, 0},
		Colliders:   []Collider{floor},
		Dynamics:    []DynamicCollider{barrier},
		Bodies:      []Body{{Pos: Vec3{0, 0.4, 0}, Vel: Vec3{0, 0, 8}}},
		Radius:      0.4,
		Restitution: 0.3,
		Friction:    0.0015,
	}
	for i := 0; i < 240; i++ { // ~1s at 240 Hz
		w.Step(1.0 / 240)
	}
	// The marble must not have passed through to the far side of the barrier.
	if z := w.Bodies[0].Pos.Z; z > 5 {
		t.Errorf("marble tunneled through the barrier: z=%.3f (barrier at z=5)", z)
	}
}

// --- Phase C: moving / load-coupled nodes ---

// triSlope is the derivative of triangle: +2/period while it ramps up, -2/period
// while it ramps down.
func TestTriSlope(t *testing.T) {
	const period = 4.0
	if got := triSlope(1, period); !approx(got, 2.0/period) { // first half, ramping up
		t.Errorf("triSlope up = %.4f, want %.4f", got, 2.0/period)
	}
	if got := triSlope(3, period); !approx(got, -2.0/period) { // second half, ramping down
		t.Errorf("triSlope down = %.4f, want %.4f", got, -2.0/period)
	}
	if got := triSlope(1, 0); got != 0 {
		t.Errorf("triSlope with zero period = %.4f, want 0", got)
	}
}

// MovePlatform slides along Axis as a triangle oscillation in [-Amp, Amp], and
// its surface velocity is the matching piecewise-constant square wave.
func TestMovePlatformSlide(t *testing.T) {
	p := MovePlatform{
		Center0: Vec3{0, 10, 0},
		Axis:    Vec3{1, 0, 0},
		Right:   Vec3{1, 0, 0}, Up: Vec3{0, 1, 0}, Dir: Vec3{0, 0, 1},
		HalfWidth: 3, HalfThick: 0.2, HalfLen: 3,
		Amp: 2, Phase: 0, Period: 4,
	}
	// The slide is a triangle oscillation: -Amp at t=0, through 0 at the quarter
	// period, +Amp at the half period, then back. It stays within [-Amp, Amp].
	if got := p.offset(0); !approx(got, -2) {
		t.Errorf("offset(0) = %.4f, want -Amp(-2)", got)
	}
	if got := p.offset(1); !approx(got, 0) { // quarter period
		t.Errorf("offset(quarter) = %.4f, want 0", got)
	}
	if got := p.offset(2); !approx(got, 2) { // half period
		t.Errorf("offset(half) = %.4f, want +Amp(2)", got)
	}
	// Surface velocity points +Axis while sliding out (first half), -Axis back.
	if v := p.SurfaceVelocity(0.5, Vec3{}); v.X <= 0 {
		t.Errorf("surface velocity should be +X while sliding out: %+v", v)
	}
	if v := p.SurfaceVelocity(2.5, Vec3{}); v.X >= 0 {
		t.Errorf("surface velocity should be -X while sliding back: %+v", v)
	}
}

// A marble resting on the sliding platform must be carried along the slide axis
// by the surface-velocity contact response (the Phase C headline capability).
func TestMovePlatformCarries(t *testing.T) {
	p := MovePlatform{
		Center0: Vec3{0, 0, 0},
		Axis:    Vec3{1, 0, 0},
		Right:   Vec3{1, 0, 0}, Up: Vec3{0, 1, 0}, Dir: Vec3{0, 0, 1},
		HalfWidth: 5, HalfThick: 0.2, HalfLen: 5,
		Amp: 1.5, Phase: 0, Period: 4,
	}
	// Marble resting on the panel top surface (top at y=0, marble centre at +r).
	w := &World{
		Gravity:     Vec3{0, -9.8, 0},
		Dynamics:    []DynamicCollider{p},
		Bodies:      []Body{{Pos: Vec3{0, 0.4, 0}}},
		Radius:      0.4,
		Restitution: 0.3,
		Friction:    0.0015,
	}
	for i := 0; i < 120; i++ { // ~0.5s, within the first (+X) half of the slide
		w.Step(1.0 / 240)
	}
	if x := w.Bodies[0].Pos.X; x <= 0 {
		t.Errorf("marble was not carried along +X by the platform: x=%.4f", x)
	}
}

// makeSeesaw builds a springboard hinged at the uphill edge, travel along +Z.
func makeSeesaw() *Seesaw {
	return &Seesaw{
		Pivot: Vec3{0, 10, 0},
		Right: Vec3{1, 0, 0}, Up: Vec3{0, 1, 0}, Dir: Vec3{0, 0, 1},
		Length: 5, HalfWidth: 2, HalfThick: 0.2,
		MaxTilt: 0.5, Stiffness: 4, Damping: 1.5, LoadGain: 3,
	}
}

// A marble riding the board bends the free end down; the tilt settles at the
// spring equilibrium LoadGain·(lever/Length)/Stiffness and never exceeds MaxTilt.
func TestSeesawTiltsUnderLoad(t *testing.T) {
	s := makeSeesaw()
	// Marble resting at the board midpoint (lever = 2.5 downhill of the hinge).
	bodies := []Body{{Pos: Vec3{0, 10 + 0.2 + 0.4, 2.5}}}
	for i := 0; i < 4000; i++ {
		s.Advance(1.0/240, bodies, 0.4)
	}
	// Equilibrium: LoadGain*(load/Length) = Stiffness*tilt => 3*(2.5/5)/4 = 0.375.
	if s.tilt <= 0 {
		t.Fatalf("board did not bend under load: tilt=%.4f", s.tilt)
	}
	if !approx2(s.tilt, 0.375, 0.03) {
		t.Errorf("settled tilt = %.4f, want ~0.375", s.tilt)
	}
	if s.tilt > s.MaxTilt {
		t.Errorf("tilt %.4f exceeded MaxTilt %.4f", s.tilt, s.MaxTilt)
	}
	// The board's forward axis now points downward (the free end has dipped).
	col, _ := s.Snapshot(0)
	box := mustBox(t, col)
	if box.Axes[2].Y >= 0 {
		t.Errorf("loaded board should dip (fwd.Y<0), got fwd=%+v", box.Axes[2])
	}
}

// Under a load whose equilibrium would exceed MaxTilt, the tilt clamps and its
// velocity is killed at the bound (no overshoot accumulation).
func TestSeesawClampsTilt(t *testing.T) {
	s := makeSeesaw()
	s.LoadGain = 20 // equilibrium 20*0.5/4 = 2.5 >> MaxTilt 0.5
	bodies := []Body{{Pos: Vec3{0, 10 + 0.2 + 0.4, 2.5}}}
	for i := 0; i < 2000; i++ {
		s.Advance(1.0/240, bodies, 0.4)
	}
	if !approx2(s.tilt, s.MaxTilt, 1e-9) {
		t.Errorf("tilt should be clamped at MaxTilt %.4f, got %.4f", s.MaxTilt, s.tilt)
	}
	if s.tiltVel > 0 {
		t.Errorf("tilt velocity should be killed at the bound, got %.4f", s.tiltVel)
	}
}

// With no marbles on it, the spring returns the board to its rest slope (tilt 0);
// and the tilt never goes negative (the board only ever bends downhill).
func TestSeesawReturnsToRest(t *testing.T) {
	s := makeSeesaw()
	s.tilt = 0.4
	for i := 0; i < 4000; i++ {
		s.Advance(1.0/240, nil, 0.4)
	}
	if !approx2(s.tilt, 0, 0.02) {
		t.Errorf("unloaded board should return to rest, got tilt=%.4f", s.tilt)
	}
	if s.tilt < 0 {
		t.Errorf("tilt must never go negative (board only bends downhill), got %.4f", s.tilt)
	}
}

// The bending surface carries a riding marble: a point downhill of the hinge
// moves downward as the tilt grows (and the carry scales with the lever arm).
func TestSeesawSurfaceVelocity(t *testing.T) {
	s := makeSeesaw()
	s.tiltVel = 0.5                           // free end descending
	v := s.SurfaceVelocity(0, Vec3{0, 10, 2}) // lever = +2 downhill of the hinge
	if v.Y >= 0 {
		t.Errorf("descending end should carry the marble downward, got vY=%.4f", v.Y)
	}
	if !approx(v.Y, -0.5*2) { // -tiltVel*lever
		t.Errorf("surface velocity vY = %.4f, want %.4f", v.Y, -0.5*2)
	}
	// Twice the lever => twice the speed.
	vFar := s.SurfaceVelocity(0, Vec3{0, 10, 4})
	if !approx(vFar.Y, 2*v.Y) {
		t.Errorf("surface velocity should scale with lever: near=%.4f far=%.4f", v.Y, vFar.Y)
	}
}

// Clone yields an independent seesaw: mutating the original's state must not
// touch the clone (no aliasing of load-coupled state across a cloned World).
func TestSeesawCloneIndependent(t *testing.T) {
	s := makeSeesaw()
	s.tilt = 0.1
	clone := s.Clone().(*Seesaw)
	s.tilt = 0.4
	if clone.tilt != 0.1 {
		t.Errorf("clone aliased the original tilt: clone=%.4f", clone.tilt)
	}
}

// --- test helpers ---

func approx2(a, b, tol float64) bool { d := a - b; return d < tol && d > -tol }

func mustBox(t *testing.T, c Collider) Box {
	t.Helper()
	box, ok := c.(Box)
	if !ok {
		t.Fatalf("expected Box, got %T", c)
	}
	return box
}
