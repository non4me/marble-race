package sim

import (
	"reflect"
	"testing"
)

func TestWorldSphereRestsOnPlane(t *testing.T) {
	w := &World{
		Gravity:   Vec3{0, -9.8, 0},
		Colliders: []Collider{Plane{N: Vec3{0, 1, 0}, D: 0}},
		Bodies:    []Body{{Pos: Vec3{0, 5, 0}}},
		Radius:    1,
	}
	for i := 0; i < 2000; i++ {
		w.Step(1.0 / 240)
	}
	// Comes to rest with its centre one radius above the ground and stays put
	// (no jitter blow-up).
	approxF(t, w.Bodies[0].Pos.Y, 1, 0.05)
	if w.Bodies[0].Vel.Len() > 0.5 {
		t.Fatalf("resting sphere still moving: vel=%v", w.Bodies[0].Vel)
	}
}

func TestWorldSphereSlidesDownRamp(t *testing.T) {
	// Plane tilted so its normal has a +X component; the downhill tangential
	// gravity direction is +X, so the sphere must accelerate in +X.
	n := Vec3{1, 2, 0}.Normalize()
	w := &World{
		Gravity:   Vec3{0, -9.8, 0},
		Colliders: []Collider{Plane{N: n, D: 0}},
		Bodies:    []Body{{Pos: n.Scale(1)}}, // resting on the surface
		Radius:    1,
	}
	prevX := w.Bodies[0].Pos.X
	moved := false
	for i := 0; i < 500; i++ {
		w.Step(1.0 / 240)
		x := w.Bodies[0].Pos.X
		if x < prevX-1e-9 {
			t.Fatalf("step %d: x went backwards uphill: %v -> %v", i, prevX, x)
		}
		if x > prevX+1e-9 {
			moved = true
		}
		prevX = x
	}
	if !moved {
		t.Fatalf("sphere never slid downhill")
	}
}

func TestWorldSpheresCollideAndSeparate(t *testing.T) {
	w := &World{
		Bodies: []Body{
			{Pos: Vec3{-2, 0, 0}, Vel: Vec3{1, 0, 0}},
			{Pos: Vec3{2, 0, 0}, Vel: Vec3{-1, 0, 0}},
		},
		Radius:      1,
		Restitution: 1,
	}
	for i := 0; i < 600; i++ {
		w.Step(1.0 / 240)
	}
	// Head-on, equal mass, e=1: velocities reverse. They must now be moving
	// apart (left body going left, right body going right).
	if w.Bodies[0].Vel.X >= 0 {
		t.Fatalf("left body should rebound to -X, vel=%v", w.Bodies[0].Vel)
	}
	if w.Bodies[1].Vel.X <= 0 {
		t.Fatalf("right body should rebound to +X, vel=%v", w.Bodies[1].Vel)
	}
}

func TestWorldStepDeterministic(t *testing.T) {
	build := func() *World {
		return &World{
			Gravity:   Vec3{0, -9.8, 0},
			Colliders: []Collider{Plane{N: Vec3{0, 1, 0}, D: 0}, Sphere{C0: Vec3{0, 1, 0}, R0: 0.7}},
			Bodies: []Body{
				{Pos: Vec3{-0.3, 5, 0}, Vel: Vec3{0.2, 0, 0.1}},
				{Pos: Vec3{0.3, 6, 0.2}, Vel: Vec3{-0.1, 0, 0}},
				{Pos: Vec3{0, 7, -0.4}, Vel: Vec3{0, 0, 0.3}},
			},
			Radius:      0.5,
			Restitution: 0.4,
			Friction:    0.1,
		}
	}
	a, b := build(), build()
	for i := 0; i < 1000; i++ {
		a.Step(1.0 / 240)
		b.Step(1.0 / 240)
	}
	if !reflect.DeepEqual(a.Bodies, b.Bodies) {
		t.Fatalf("identical worlds diverged:\n a=%v\n b=%v", a.Bodies, b.Bodies)
	}
}

func TestWorldCloneIsIndependent(t *testing.T) {
	w := &World{
		Gravity: Vec3{0, -9.8, 0},
		Bodies:  []Body{{Pos: Vec3{0, 5, 0}}},
		Radius:  1,
	}
	c := w.Clone()
	c.Bodies[0].Pos = Vec3{99, 99, 99}
	if w.Bodies[0].Pos == c.Bodies[0].Pos {
		t.Fatalf("Clone shares the Bodies slice")
	}
}
