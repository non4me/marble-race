package sim

import "math"

// Vec3 is a 3D vector used by the deterministic physics sim.
//
// Determinism contract: every method here uses only the IEEE-754
// correctly-rounded op-set (+ - * /, comparisons, math.Sqrt), which is
// bit-identical between the native server build and the GOOS=js/GOARCH=wasm
// verifier. Do NOT introduce math.Sin/Cos/Pow/etc. into this type — their wasm
// implementations are not guaranteed to match native.
type Vec3 struct {
	X, Y, Z float64
}

// Add returns a + b.
func (a Vec3) Add(b Vec3) Vec3 { return Vec3{a.X + b.X, a.Y + b.Y, a.Z + b.Z} }

// Sub returns a - b.
func (a Vec3) Sub(b Vec3) Vec3 { return Vec3{a.X - b.X, a.Y - b.Y, a.Z - b.Z} }

// Scale returns a scaled by s.
func (a Vec3) Scale(s float64) Vec3 { return Vec3{a.X * s, a.Y * s, a.Z * s} }

// Dot returns the dot product a · b.
func (a Vec3) Dot(b Vec3) float64 { return a.X*b.X + a.Y*b.Y + a.Z*b.Z }

// Cross returns the cross product a × b (right-hand rule).
func (a Vec3) Cross(b Vec3) Vec3 {
	return Vec3{
		a.Y*b.Z - a.Z*b.Y,
		a.Z*b.X - a.X*b.Z,
		a.X*b.Y - a.Y*b.X,
	}
}

// LenSq returns the squared length |a|². Prefer this over Len for comparisons
// to avoid an unnecessary sqrt.
func (a Vec3) LenSq() float64 { return a.X*a.X + a.Y*a.Y + a.Z*a.Z }

// Len returns the Euclidean length |a|.
func (a Vec3) Len() float64 { return math.Sqrt(a.LenSq()) }

// DistSq returns the squared distance between a and b.
func (a Vec3) DistSq(b Vec3) float64 { return a.Sub(b).LenSq() }

// Normalize returns a unit vector in the direction of a. The zero vector
// normalizes to the zero vector (never NaN).
func (a Vec3) Normalize() Vec3 {
	l := a.Len()
	if l == 0 {
		return Vec3{}
	}
	return a.Scale(1 / l)
}
