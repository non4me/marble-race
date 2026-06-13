package sim

import "testing"

func TestCourseDescribeColliderKinds(t *testing.T) {
	c := Course{
		Gravity:    Vec3{0, -9.8, 0},
		Centerline: NewCenterline([]Vec3{{0, 10, 0}, {0, 0, 5}}),
		Gates:      []float64{0.5, 1.0},
		Spawns:     []Vec3{{1, 2, 3}},
		Colliders: []Collider{
			Plane{N: Vec3{0, 1, 0}, D: 0},
			Box{Center: Vec3{1, 2, 3}, Half: Vec3{1, 1, 1}, Axes: [3]Vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}},
			Sphere{C0: Vec3{4, 5, 6}, R0: 0.9},
			Capsule{A: Vec3{0, 0, 0}, B: Vec3{0, 1, 0}, R0: 0.6},
			Tube{A: Vec3{0, 0, 0}, B: Vec3{0, 0, 5}, R0: 5},
		},
	}
	d := c.Describe()

	if d.Gravity != [3]float64{0, -9.8, 0} {
		t.Errorf("gravity = %v", d.Gravity)
	}
	if d.Radius != marbleRadius {
		t.Errorf("radius = %v, want default %v for a course with no Radius set", d.Radius, marbleRadius)
	}
	if len(d.Centerline) != 2 || d.Centerline[1] != [3]float64{0, 0, 5} {
		t.Errorf("centerline = %v", d.Centerline)
	}
	if len(d.Gates) != 2 || len(d.Spawns) != 1 || d.Spawns[0] != [3]float64{1, 2, 3} {
		t.Errorf("gates/spawns = %v / %v", d.Gates, d.Spawns)
	}
	kinds := []string{"plane", "box", "sphere", "capsule", "tube"}
	if len(d.Colliders) != len(kinds) {
		t.Fatalf("colliders = %d, want %d", len(d.Colliders), len(kinds))
	}
	for i, k := range kinds {
		if d.Colliders[i].Kind != k {
			t.Errorf("collider %d kind = %q, want %q", i, d.Colliders[i].Kind, k)
		}
	}
	if d.Colliders[2].R != 0.9 {
		t.Errorf("sphere r = %v, want 0.9", d.Colliders[2].R)
	}
	if d.Colliders[3].A != [3]float64{0, 0, 0} || d.Colliders[3].B != [3]float64{0, 1, 0} {
		t.Errorf("capsule a/b = %v/%v", d.Colliders[3].A, d.Colliders[3].B)
	}
	// Tube: bore axis A→B and inner radius R the renderer draws the glass from.
	if d.Colliders[4].A != [3]float64{0, 0, 0} || d.Colliders[4].B != [3]float64{0, 0, 5} || d.Colliders[4].R != 5 {
		t.Errorf("tube a/b/r = %v/%v/%v, want {0,0,0}/{0,0,5}/5", d.Colliders[4].A, d.Colliders[4].B, d.Colliders[4].R)
	}
}

func TestCourseDescribeDynamicNodes(t *testing.T) {
	r, up, dir := Vec3{1, 0, 0}, Vec3{0, 1, 0}, Vec3{0, 0, 1}
	c := Course{
		Gravity:    Vec3{0, -9.8, 0},
		Centerline: NewCenterline([]Vec3{{0, 10, 0}, {0, 0, 5}}),
		Gates:      []float64{1.0},
		Spawns:     []Vec3{{0, 10, 0}},
		Dynamics: []DynamicCollider{
			Mine{Center: Vec3{1, 2, 3}, NubR: 0.3, BlastR: 2, Period: 4, BlastDur: 1},
			PopBarrier{Base: Vec3{0, 0, 5}, Right: r, Up: up, Dir: dir, HalfWidth: 2, HalfThick: 0.3, Height: 3, Period: 4, UpDur: 1},
			MovePlatform{Center0: Vec3{0, 1, 8}, Axis: r, Right: r, Up: up, Dir: dir, HalfWidth: 2, HalfThick: 0.3, HalfLen: 3, Amp: 1.5, Period: 3},
			&Seesaw{Pivot: Vec3{0, 1, 12}, Right: r, Up: up, Dir: dir, Length: 5, HalfWidth: 3, HalfThick: 0.3, MaxTilt: 0.2},
		},
	}
	d := c.Describe()

	wantKinds := []string{"mine", "barrier", "platform", "seesaw"}
	if len(d.Nodes) != len(wantKinds) {
		t.Fatalf("nodes = %d, want %d", len(d.Nodes), len(wantKinds))
	}
	for i, k := range wantKinds {
		if d.Nodes[i].Kind != k {
			t.Errorf("node %d kind = %q, want %q", i, d.Nodes[i].Kind, k)
		}
	}
	// The rest collider for each box-node carries the geometry the renderer needs.
	if d.Nodes[0].Collider.Kind != "sphere" || d.Nodes[0].Collider.R != 0.3 {
		t.Errorf("mine rest = %+v, want sphere r=0.3", d.Nodes[0].Collider)
	}
	for _, i := range []int{1, 2, 3} {
		if d.Nodes[i].Collider.Kind != "box" {
			t.Errorf("node %d rest kind = %q, want box", i, d.Nodes[i].Collider.Kind)
		}
	}
	// A static course emits no nodes (the field stays absent in JSON).
	if static, _ := LookupCourse("vertical", "v1", 8); static.Describe().Nodes != nil {
		t.Errorf("static course should describe no dynamic nodes, got %d", len(static.Describe().Nodes))
	}
}

// TestVerticalV3DescribesDynamics is a property test: every assembled v3 course
// describes exactly its dynamic nodes, with a known kind and finite rest
// geometry, and across many seeds at least one dynamic node is laid (else the
// descriptor would carry nothing for the renderer to animate).
func TestVerticalV3DescribesDynamics(t *testing.T) {
	const n = 8
	known := map[string]bool{"mine": true, "barrier": true, "platform": true, "seesaw": true}
	totalNodes := 0
	for _, seed := range verticalSeeds(40) {
		course := verticalV3(n, NewRNG(seed))
		d := course.Describe()
		if len(d.Nodes) != len(course.Dynamics) {
			t.Fatalf("seed %x: described %d nodes, course has %d dynamics", seed.ServerSeed[:3], len(d.Nodes), len(course.Dynamics))
		}
		for i, nd := range d.Nodes {
			if !known[nd.Kind] {
				t.Errorf("seed %x: node %d unknown kind %q", seed.ServerSeed[:3], i, nd.Kind)
			}
			if !colliderDescFinite(nd.Collider) {
				t.Errorf("seed %x: node %d (%s) has non-finite rest geometry", seed.ServerSeed[:3], i, nd.Kind)
			}
		}
		totalNodes += len(d.Nodes)
	}
	if totalNodes == 0 {
		t.Error("no dynamic nodes described across 40 seeds; the v3 palette never lays a dynamic element")
	}
}

// TestDescribeCourseFor checks the seed-derived geometry helper that the round
// uses to expose a procedural course's layout without revealing the seed:
// determinism (same seed → identical geometry), seed-sensitivity (different
// seeds → different layouts), and that a non-course track is rejected.
func TestDescribeCourseFor(t *testing.T) {
	desc := RaceDescriptor{TrackID: "vertical", TrackVersion: "v3", MarbleCount: 8, Forms: equalForms(8)}
	seeds := verticalSeeds(2)

	a, ok := DescribeCourseFor(desc, seeds[0])
	if !ok {
		t.Fatal("v3 should describe a course")
	}
	again, _ := DescribeCourseFor(desc, seeds[0])
	if len(a.Colliders) != len(again.Colliders) || len(a.Nodes) != len(again.Nodes) {
		t.Fatalf("non-deterministic: %d/%d colliders, %d/%d nodes", len(a.Colliders), len(again.Colliders), len(a.Nodes), len(again.Nodes))
	}
	for i := range a.Colliders {
		if a.Colliders[i] != again.Colliders[i] {
			t.Fatalf("collider %d differs across identical-seed calls", i)
		}
	}

	// A different seed must yield a different layout (the track is seed-derived).
	b, _ := DescribeCourseFor(desc, seeds[1])
	if len(a.Colliders) == len(b.Colliders) && len(a.Nodes) == len(b.Nodes) {
		sameGeom := true
		for i := range a.Colliders {
			if a.Colliders[i] != b.Colliders[i] {
				sameGeom = false
				break
			}
		}
		if sameGeom {
			t.Error("two different seeds produced identical geometry; the track is not seed-derived")
		}
	}

	// The legacy 1D oval is not a 3D course, so it has no describable geometry.
	if _, ok := DescribeCourseFor(RaceDescriptor{TrackID: "oval", TrackVersion: "v1", MarbleCount: 8, Forms: equalForms(8)}, seeds[0]); ok {
		t.Error("oval@v1 should not describe a course")
	}
}

// colliderDescFinite reports whether a described collider's populated fields are
// all finite, catching any NaN/Inf in a node's rest geometry.
func colliderDescFinite(c ColliderDesc) bool {
	fin3 := func(a [3]float64) bool { return finite(a[0]) && finite(a[1]) && finite(a[2]) }
	return fin3(c.N) && finite(c.D) && fin3(c.Center) && fin3(c.Half) &&
		fin3(c.Axes[0]) && fin3(c.Axes[1]) && fin3(c.Axes[2]) &&
		finite(c.R) && fin3(c.A) && fin3(c.B)
}

func TestCourseDescribeDeterministic(t *testing.T) {
	c, _ := LookupCourse("vertical", "v1", 8)
	a := c.Describe()
	b := c.Describe()
	if len(a.Colliders) != len(b.Colliders) || len(a.Colliders) < 5 {
		t.Fatalf("collider count unstable/small: %d vs %d", len(a.Colliders), len(b.Colliders))
	}
}
