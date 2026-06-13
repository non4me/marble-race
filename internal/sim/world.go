package sim

// Body is one marble: a sphere of the world's Radius with a position and
// velocity. Mass is uniform across bodies (equal-mass impulse resolution).
//
// SP9 #58 (vertical@v7) per-marble recovery state — used ONLY when the course
// opts in via Course.RecoveryTimeS > 0. Three plain floats added per body
// (Course.RecoveryTimeS == 0 leaves them untouched, so legacy courses
// v1–v6/test are byte-identical):
//   - VAlongPrev — along-tangent speed at the END of the previous step's
//     min-roll clamp. Used to detect "vAlong dropped this tick" → collision
//     impulse → arm recovery.
//   - RecoveryStartT — sim time the most recent recovery armed at; > 0 means
//     "recovery is currently running". 0 (zero-value) means "no active
//     recovery", which is the spawn state, so the first-tick clamp falls
//     through to the hard floor exactly as in v5/v6 — initial spin-up is NOT
//     a recovery (Vlad msg 1088 specifies recovery is after AN IMPACT, not
//     a generic 2 s ramp from a standstill).
//   - RecoveryStartV — vAlong at the moment recovery armed. The ramp climbs
//     linearly from this back up to vMin over Course.RecoveryTimeS seconds.
//
// All driven by velocity + sim time + the same + - * / op-set the sim uses
// elsewhere, so native stays bit-identical to the wasm verifier.
type Body struct {
	Pos            Vec3
	Vel            Vec3
	VAlongPrev     float64
	RecoveryStartT float64
	RecoveryStartV float64
}

// World is a fixed-step sphere-physics simulation. All bodies share Radius,
// Restitution (bounciness, 0..1) and Friction (tangential damping on contact,
// 0..1).
//
// Determinism contract: Step is pure given the world state and dt. Bodies are
// integrated and resolved strictly in ascending index order; sphere-sphere
// pairs are resolved in (i<j) order. No maps, no transcendental functions.
type World struct {
	Gravity     Vec3
	Colliders   []Collider
	Bodies      []Body
	Radius      float64
	Restitution float64
	Friction    float64
	// Drag linearly damps every body's velocity each integration substep
	// (Vel *= 1 - Drag·h), giving a terminal velocity that caps top speed and
	// bunches the field (Course.Drag, vertical@v15 — Vlad msgs 2329/2330/2331).
	// Zero is a no-op, so courses that don't set it stay byte-identical.
	Drag        float64
	SubSteps    int // collision substeps per Step; <=0 defaults to 4
	// Dynamics are time-varying colliders (mines, barriers, seesaws, platforms),
	// evaluated each substep at Time and resolved after the static colliders.
	Dynamics []DynamicCollider
	// Time is the absolute sim time (seconds) at the start of the next Step. Step
	// advances it by dt; callers may set it before the first Step. When Dynamics
	// is empty it has no effect, so static courses are byte-identical to before.
	Time float64
}

// Clone deep-copies the world so it can be advanced independently.
func (w *World) Clone() *World {
	cp := *w
	cp.Bodies = append([]Body(nil), w.Bodies...)
	cp.Colliders = append([]Collider(nil), w.Colliders...)
	// Deep-copy dynamics via Clone so a stateful (load-coupled) node like Seesaw
	// is not aliased between the original and the clone.
	if w.Dynamics != nil {
		cp.Dynamics = make([]DynamicCollider, len(w.Dynamics))
		for i, dc := range w.Dynamics {
			cp.Dynamics[i] = dc.Clone()
		}
	}
	return &cp
}

// Step advances the simulation by dt seconds using semi-implicit Euler over
// SubSteps internal substeps (continuous-enough collision to avoid tunneling on
// fast descents).
func (w *World) Step(dt float64) {
	sub := w.SubSteps
	if sub <= 0 {
		sub = 4
	}
	h := dt / float64(sub)
	base := w.Time
	// Precompute static-collider AABBs once per Step so the per-substep cull in
	// resolveStatic is O(B*C) cheap-compares + O(B*k) Contact calls instead of
	// O(B*C) Contact calls. Static colliders cannot move within a Step, so the
	// bounds are stable across all substeps. SP9 #143.
	bounds := w.staticBounds()
	for s := 0; s < sub; s++ {
		w.integrate(h)
		w.resolveStatic(bounds)
		w.advanceDynamics(h)
		w.resolveDynamic(base + float64(s)*h)
		w.resolvePairs()
	}
	w.Time = base + dt
}

// staticBounds returns the AABB of every static collider in w, in the same
// order as w.Colliders. Recomputed every Step so a caller mutating Colliders
// between Steps stays correct (a course is built once and frozen in practice,
// but the World API doesn't promise that — the per-Step cost is O(C) of cheap
// arithmetic, negligible against the per-substep O(B*C) Contact-cull win).
func (w *World) staticBounds() []aabb {
	out := make([]aabb, len(w.Colliders))
	for i, c := range w.Colliders {
		out[i] = colliderBounds(c)
	}
	return out
}

// integrate applies gravity (then optional linear drag) and advances positions,
// in body index order. Drag == 0 leaves the loop bit-identical to the legacy
// gravity-only integrator, so courses that don't opt in keep their goldens; when
// Drag > 0 each velocity is scaled by (1 - Drag·h) after the gravity kick, giving
// a terminal velocity that caps top speed and bunches the field (vertical@v15).
// Only + - * / are used, so native stays bit-identical to the wasm verifier.
func (w *World) integrate(h float64) {
	g := w.Gravity.Scale(h)
	if w.Drag > 0 {
		damp := 1 - w.Drag*h
		for i := range w.Bodies {
			w.Bodies[i].Vel = w.Bodies[i].Vel.Add(g).Scale(damp)
			w.Bodies[i].Pos = w.Bodies[i].Pos.Add(w.Bodies[i].Vel.Scale(h))
		}
		return
	}
	for i := range w.Bodies {
		w.Bodies[i].Vel = w.Bodies[i].Vel.Add(g)
		w.Bodies[i].Pos = w.Bodies[i].Pos.Add(w.Bodies[i].Vel.Scale(h))
	}
}

// resolveStatic pushes each body out of every collider it penetrates and
// applies a normal+friction velocity response, in (body, collider) order.
//
// bounds is the per-collider AABB precomputed in Step (one slot per
// w.Colliders entry, same order). The broadphase cull is a bit-identical
// optimisation: when bounds[k] does not overlap body i's bounding sphere,
// Contact would have returned hit=false, so skipping the call changes
// nothing about the post-resolve Body state. When the cull says "test",
// Contact is invoked with the exact same arguments as the brute-force
// loop and produces the exact same (normal, depth, hit) — so the golden
// outputs and the native↔wasm provably-fair gate stay bit-identical
// (SP9 #143 design contract).
func (w *World) resolveStatic(bounds []aabb) {
	r := w.Radius
	for i := range w.Bodies {
		for k, col := range w.Colliders {
			// Cull against the CURRENT body position, not a snapshot taken
			// before the inner loop. A prior collider in this same iteration
			// may have already pushed the body, and the brute-force version
			// always re-tests at the new position — if we cull against the
			// pre-move position we can wrongly skip a collider the body has
			// since moved INTO, breaking bit-identity with the goldens.
			if !bounds[k].overlapsSphereBounds(w.Bodies[i].Pos, r) {
				continue
			}
			n, depth, hit := col.Contact(w.Bodies[i].Pos, r)
			if !hit {
				continue
			}
			w.Bodies[i].Pos = w.Bodies[i].Pos.Add(n.Scale(depth))
			vn := w.Bodies[i].Vel.Dot(n)
			if vn < 0 { // moving into the surface
				// Remove the normal component (scaled by restitution) ...
				w.Bodies[i].Vel = w.Bodies[i].Vel.Sub(n.Scale(vn * (1 + w.Restitution)))
				// ... then damp what remains tangentially by friction.
				tangent := w.Bodies[i].Vel.Sub(n.Scale(w.Bodies[i].Vel.Dot(n)))
				w.Bodies[i].Vel = w.Bodies[i].Vel.Sub(tangent.Scale(w.Friction))
			}
		}
	}
}

// advanceDynamics lets each load-coupled node update its internal state from the
// current bodies before this substep's contacts are resolved. h is the substep
// duration. Time-driven nodes implement Advance as a no-op, so when Dynamics is
// empty (or all time-driven) this is inert and static courses are unaffected.
func (w *World) advanceDynamics(h float64) {
	for _, dc := range w.Dynamics {
		dc.Advance(h, w.Bodies, w.Radius)
	}
}

// resolveDynamic resolves contacts against the time-varying colliders at sim
// time t, in (body, dynamic) order. It mirrors resolveStatic but works relative
// to the surface velocity, so a moving surface (Phase C) carries the marble; for
// time-activated-only nodes SurfaceVelocity is zero and this reduces exactly to
// the static response. When Dynamics is empty the loop body never runs.
func (w *World) resolveDynamic(t float64) {
	for i := range w.Bodies {
		for _, dc := range w.Dynamics {
			col, active := dc.Snapshot(t)
			if !active {
				continue
			}
			n, depth, hit := col.Contact(w.Bodies[i].Pos, w.Radius)
			if !hit {
				continue
			}
			w.Bodies[i].Pos = w.Bodies[i].Pos.Add(n.Scale(depth))
			sv := dc.SurfaceVelocity(t, w.Bodies[i].Pos)
			rel := w.Bodies[i].Vel.Sub(sv) // velocity relative to the surface
			vn := rel.Dot(n)
			if vn < 0 { // closing on the surface
				rel = rel.Sub(n.Scale(vn * (1 + w.Restitution)))
				tangent := rel.Sub(n.Scale(rel.Dot(n)))
				rel = rel.Sub(tangent.Scale(w.Friction))
				w.Bodies[i].Vel = rel.Add(sv) // back into world frame
			}
		}
	}
}

// resolvePairs resolves sphere-sphere overlaps with split positional correction
// and equal-mass restitution impulses, in (i<j) order.
func (w *World) resolvePairs() {
	n := len(w.Bodies)
	minDist := 2 * w.Radius
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			delta := w.Bodies[j].Pos.Sub(w.Bodies[i].Pos)
			distSq := delta.LenSq()
			if distSq >= minDist*minDist || distSq == 0 {
				continue
			}
			dist := delta.Len()
			normal := delta.Scale(1 / dist) // points from i toward j
			half := (minDist - dist) * 0.5
			w.Bodies[i].Pos = w.Bodies[i].Pos.Sub(normal.Scale(half))
			w.Bodies[j].Pos = w.Bodies[j].Pos.Add(normal.Scale(half))

			relVel := w.Bodies[j].Vel.Sub(w.Bodies[i].Vel).Dot(normal)
			if relVel < 0 { // closing
				impulse := -(1 + w.Restitution) * relVel * 0.5
				w.Bodies[i].Vel = w.Bodies[i].Vel.Sub(normal.Scale(impulse))
				w.Bodies[j].Vel = w.Bodies[j].Vel.Add(normal.Scale(impulse))
			}
		}
	}
}
