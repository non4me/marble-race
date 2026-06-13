package sim

import (
	"math"
	"testing"
)

func TestVec3AddSubScale(t *testing.T) {
	a := Vec3{1, 2, 3}
	b := Vec3{4, 5, 6}
	if got := a.Add(b); got != (Vec3{5, 7, 9}) {
		t.Fatalf("Add = %v, want {5 7 9}", got)
	}
	if got := b.Sub(a); got != (Vec3{3, 3, 3}) {
		t.Fatalf("Sub = %v, want {3 3 3}", got)
	}
	if got := a.Scale(2); got != (Vec3{2, 4, 6}) {
		t.Fatalf("Scale = %v, want {2 4 6}", got)
	}
}

func TestVec3Dot(t *testing.T) {
	if got := (Vec3{1, 2, 3}).Dot(Vec3{4, 5, 6}); got != 32 {
		t.Fatalf("Dot = %v, want 32", got)
	}
	// Orthogonal basis vectors have zero dot product.
	if got := (Vec3{1, 0, 0}).Dot(Vec3{0, 1, 0}); got != 0 {
		t.Fatalf("Dot orthogonal = %v, want 0", got)
	}
}

func TestVec3Cross(t *testing.T) {
	x := Vec3{1, 0, 0}
	y := Vec3{0, 1, 0}
	z := Vec3{0, 0, 1}
	// Right-hand rule: x × y = z, y × z = x, z × x = y.
	if got := x.Cross(y); got != z {
		t.Fatalf("x×y = %v, want %v", got, z)
	}
	if got := y.Cross(z); got != x {
		t.Fatalf("y×z = %v, want %v", got, x)
	}
	if got := z.Cross(x); got != y {
		t.Fatalf("z×x = %v, want %v", got, y)
	}
}

func TestVec3LenLenSq(t *testing.T) {
	v := Vec3{3, 4, 0}
	if got := v.LenSq(); got != 25 {
		t.Fatalf("LenSq = %v, want 25", got)
	}
	if got := v.Len(); got != 5 {
		t.Fatalf("Len = %v, want 5", got)
	}
}

func TestVec3DistSq(t *testing.T) {
	a := Vec3{1, 1, 1}
	b := Vec3{1, 5, 4} // delta (0,4,3) -> 25
	if got := a.DistSq(b); got != 25 {
		t.Fatalf("DistSq = %v, want 25", got)
	}
}

func TestVec3Normalize(t *testing.T) {
	v := Vec3{0, 3, 0}.Normalize()
	if v != (Vec3{0, 1, 0}) {
		t.Fatalf("Normalize = %v, want {0 1 0}", v)
	}
	// Normalizing the zero vector must return zero, never NaN.
	z := Vec3{0, 0, 0}.Normalize()
	if z != (Vec3{0, 0, 0}) {
		t.Fatalf("Normalize(zero) = %v, want {0 0 0}", z)
	}
	if math.IsNaN(z.X) || math.IsNaN(z.Y) || math.IsNaN(z.Z) {
		t.Fatalf("Normalize(zero) produced NaN: %v", z)
	}
}
