package sim

// ConnectorChessPiece is a chess-piece-shaped obstacle that slides back and forth
// ACROSS the lane (along Axis) on a triangle wave, riding on a connector runway
// floor. Unlike MovePlatform it is NOT a floor — Snapshot returns a SPHERE the
// size of the piece, so a marble rolling down the runway must dodge the sweeping
// piece (Vlad msg 1999: «фигура — это ПРЕПЯТСТВИЕ»). It feeds the deterministic
// outcome (it is a real obstacle), so every op stays in the verifier-safe set
// (+ - * / and the triangle/triSlope int-truncation helpers — no trig), keeping
// native == wasm bit-for-bit. The runway floor underneath is a normal static
// floor added by the builder, so a marble nudged sideways by the piece always has
// floor beneath it and keeps going. Time-driven and stateless (Advance is a no-op).
type ConnectorChessPiece struct {
	Center0 Vec3    // rest centre of the piece sphere (runway centre, PieceR above the floor)
	Axis    Vec3    // lateral slide axis (unit) across the lane
	Up      Vec3    // up axis (unit) — cosmetic, for the renderer's piece orientation
	Dir     Vec3    // down-course axis (unit) — cosmetic, for the renderer's runway strip
	PieceR  float64 // piece sphere radius (obstacle + rendered piece bound)
	Amp     float64 // slide half-throw along Axis
	Phase   float64 // time offset of the slide
	Period  float64 // seconds per full back-and-forth
}

// offset is the piece's signed displacement along Axis at time t, a triangle
// oscillation in [-Amp, Amp].
func (p ConnectorChessPiece) offset(t float64) float64 {
	return (triangle(t-p.Phase, p.Period)*2 - 1) * p.Amp
}

func (p ConnectorChessPiece) center(t float64) Vec3 {
	return p.Center0.Add(p.Axis.Scale(p.offset(t)))
}

func (p ConnectorChessPiece) Snapshot(t float64) (Collider, bool) {
	return Sphere{C0: p.center(t), R0: p.PieceR}, true
}

// SurfaceVelocity is the time-derivative of center along Axis: a piecewise-constant
// square wave of magnitude 2·Amp·(2/Period), so a marble the piece bumps is carried
// sideways with it (independent of the contact point).
func (p ConnectorChessPiece) SurfaceVelocity(t float64, _ Vec3) Vec3 {
	return p.Axis.Scale(p.Amp * 2 * triSlope(t-p.Phase, p.Period))
}

func (p ConnectorChessPiece) Advance(h float64, bodies []Body, radius float64) {} // time-driven

func (p ConnectorChessPiece) Clone() DynamicCollider { return p } // immutable value

// Rest is the piece at its rest centre (zero slide offset); the renderer slides it
// along the per-frame NodeState centre (A) on the slide axis (B).
func (p ConnectorChessPiece) Rest() (string, Collider) {
	return "connector", Sphere{C0: p.Center0, R0: p.PieceR}
}

func (p ConnectorChessPiece) Render(t float64) NodeState {
	c := p.center(t)
	return NodeState{
		Kind:   "connector",
		A:      [3]float64{c.X, c.Y, c.Z},
		B:      [3]float64{p.Axis.X, p.Axis.Y, p.Axis.Z}, // slide axis for the renderer
		Scale:  p.PieceR,
		Active: true,
	}
}
