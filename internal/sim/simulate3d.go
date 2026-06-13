package sim

import (
	"fmt"
	"sort"

	"github.com/vt/marble-race-betting/internal/domain"
)

// 3D-sim determinism contract (changing any constant here changes every outcome
// and requires a track_version bump):
//   - dt is the same fixed 1/stepHz tick as the 1D sim.
//   - RNG draw schedule is state-independent: at init each marble draws 3 floats
//     (spawn jitter) in MarbleID order; then every step each marble draws 1
//     float (momentum streak) in MarbleID order, whether or not it has finished.
//   - World.Step resolves contacts/pairs in fixed index order.
//   - Gate-crossing order is (gate, progress desc, MarbleID asc).
//   - Only + - * / sqrt are used in the authoritative path (native==wasm).
const (
	courseSampleEvery = 8            // ~30 Hz playback frames at stepHz=240
	courseMaxSteps    = stepHz * 120 // 2-virtual-minute guard (fits vertical@v2's ~75 s descent; v1 still exits early via allFinished, so its outcome is unchanged)
	marbleRadius      = 0.4          // default ball; a course may override via Course.Radius (vertical@v4 uses 0.8 — SP8 #3)
	courseRestitution = 0.3          // mild bounciness
	// Friction is applied once per collision substep (4 substeps × 240 Hz =
	// 960/s), so it must be small: this gives marbles a terminal speed of a few
	// m/s down the slope and a race of ~10-13 virtual seconds.
	courseFriction = 0.0015
	spawnJitter    = 0.15 // ± world units of seeded spawn offset
	// Seeded per-marble momentum (AR(1)) drives the down-course pace, exactly
	// as in the 1D sim, so the hidden seed — not just public form — determines
	// the finish (the provably-fair requirement). Form is a smaller bias on top.
	momentumDecay = 0.92 // AR(1) persistence of a marble's pace streak
	momentumKick  = 3.0  // seeded acceleration injected per step
	formAssist    = 0.8  // downhill acceleration per form point
	lateralScale  = 0.4  // sideways scatter as a fraction of momentum
	// pV7ImpulseDrop is the per-tick along-tangent speed drop that arms the
	// SP9 #58 soft-recovery floor (Vlad msg 1088, used only when the course
	// opts in via Course.RecoveryTimeS > 0). Bigger than what one tick of
	// gravity along the steepest tangent could subtract (g·1/stepHz ≈ 0.041
	// m/s at sinθ=1) but small enough that any genuine collision/friction
	// impulse clears it. Detection is "VAlong dropped between ticks by more
	// than this" — that's a real impact, not gravity-along-tangent decay or
	// integration noise.
	pV7ImpulseDrop = 0.1
)

// SimulateAny is the single race entrypoint: it routes to the 3D physics sim
// (SimulateCourse) when the descriptor names a registered course, otherwise to
// the legacy 1D oval sim (Simulate). Both produce the same Finish/Checkpoints
// authority, so every consumer — the round outcome, odds Monte-Carlo, the
// in-running board, and the WASM verifier — stays track-type agnostic and the
// fairness check is uniform.
func SimulateAny(desc RaceDescriptor, seed domain.Seed) (Outcome, error) {
	if CourseExists(desc.TrackID, desc.TrackVersion) {
		return SimulateCourse(desc, seed)
	}
	return Simulate(desc, seed)
}

// buildCourse assembles the Course a race runs for desc, drawing a procedural
// layout from rng (the draws come first on the stream, so SimulateCourse then
// continues the same stream with the spawn permutation and jitter). A static
// course ignores rng. It errors when the descriptor names no registered course.
func buildCourse(desc RaceDescriptor, rng *RNG) (Course, error) {
	key := desc.TrackID + "@" + desc.TrackVersion
	if staticBuild, ok := courseBuilders[key]; ok {
		return staticBuild(desc.MarbleCount), nil
	}
	if procBuild, ok := proceduralBuilders[key]; ok {
		return procBuild(desc.MarbleCount, rng), nil
	}
	return Course{}, fmt.Errorf("unknown course %s@%s", desc.TrackID, desc.TrackVersion)
}

// DescribeCourseFor builds the course a race would run for desc+seed and returns
// its renderable geometry. For a procedural track the layout is a function of the
// hidden seed, so this reproduces the SAME RNG-first assembly SimulateCourse
// performs (and the verifier reproduces) — the seed itself is never exposed in
// the result. The bool is false when the descriptor names no 3D course (e.g. the
// legacy 1D oval) or the marble count is invalid, so callers can skip geometry.
// Pure: same descriptor+seed yields a byte-identical CourseDesc.
func DescribeCourseFor(desc RaceDescriptor, seed domain.Seed) (CourseDesc, bool) {
	if desc.MarbleCount < 2 || !CourseExists(desc.TrackID, desc.TrackVersion) {
		return CourseDesc{}, false
	}
	rng := NewRNG(seed)
	course, err := buildCourse(desc, rng)
	if err != nil {
		return CourseDesc{}, false
	}
	cd := course.Describe()
	// Replicate the same Fisher-Yates perm that simulateCourseRun draws
	// from the post-buildCourse RNG state. Identity perm when the course
	// doesn't opt into RandomizeSpawns. Must match simulate3d.go EXACTLY
	// — same draw order, same int(rng.Float64() * float64(i+1)) formula,
	// same > i clamp — or the dispense lineup will diverge from the
	// race playback positions. Vlad msg 1878/1900.
	n := desc.MarbleCount
	perm := make([]int, n)
	for i := range perm {
		perm[i] = i
	}
	if course.RandomizeSpawns {
		for i := n - 1; i >= 1; i-- {
			j := int(rng.Float64() * float64(i+1))
			if j > i {
				j = i
			}
			perm[i], perm[j] = perm[j], perm[i]
		}
		cd.SpawnPerm = perm
	}
	return cd, true
}

// SimulateCourse deterministically runs a 3D physics race through a Course and
// returns the same Finish/Checkpoints authority as the 1D Simulate, plus 3D
// Points per frame for the renderer. It is pure: same descriptor + seed always
// yields a byte-identical Outcome.
func SimulateCourse(desc RaceDescriptor, seed domain.Seed) (Outcome, error) {
	n := desc.MarbleCount
	if n < 2 {
		return Outcome{}, fmt.Errorf("marble_count must be >= 2, got %d", n)
	}
	if len(desc.Forms) != n {
		return Outcome{}, fmt.Errorf("forms length %d != marble_count %d", len(desc.Forms), n)
	}
	rng := NewRNG(seed)

	// Assemble the course. Procedural layouts are drawn from the RNG here, so
	// their draws come FIRST on the stream (before the spawn permutation and
	// jitter below) and are part of the same provably-fair derivation the
	// verifier reproduces.
	course, err := buildCourse(desc, rng)
	if err != nil {
		return Outcome{}, err
	}

	return simulateCourseRun(desc, course, rng)
}

// simulateCourseRun integrates the physics for an already-built course on the
// (already-positioned) RNG stream. Split out of SimulateCourse so a test can run
// a hand-built Course; SimulateCourse builds the course from the descriptor (its
// procedural draws come first on the stream) and hands it straight here. The RNG
// must be at the position SimulateCourse left it (right after the course draws).
func simulateCourseRun(desc RaceDescriptor, course Course, rng *RNG) (Outcome, error) {
	n := desc.MarbleCount

	// Optional seed-derived start grid. When the course opts in via
	// RandomizeSpawns, marble i takes spawn slot perm[i] instead of slot i, so
	// the starting order differs every race while staying provably-fair (the
	// permutation is drawn from the same hidden seed the verifier re-derives).
	// The draws happen here, BEFORE the jitter loop, and ONLY for opted-in
	// courses — so a fixed-grid course (v1/v2/test) draws nothing extra and its
	// golden outcome is unchanged. perm is identity when the flag is off.
	perm := make([]int, n)
	for i := range perm {
		perm[i] = i
	}
	if course.RandomizeSpawns {
		// Fisher-Yates: n-1 draws in descending order, same op-set as the rest
		// of the sim (so native==wasm), consuming RNG before any jitter draw.
		for i := n - 1; i >= 1; i-- {
			j := int(rng.Float64() * float64(i+1))
			if j > i {
				j = i // guard the rng.Float64()==1.0 edge so the swap stays in range
			}
			perm[i], perm[j] = perm[j], perm[i]
		}
	}

	// Spawn bodies, perturbed by a fixed 3-draws-per-marble jitter schedule.
	bodies := make([]Body, n)
	for i := 0; i < n; i++ {
		dx := (2*rng.Float64() - 1) * spawnJitter
		dy := (2*rng.Float64() - 1) * spawnJitter
		dz := (2*rng.Float64() - 1) * spawnJitter
		bodies[i] = Body{Pos: course.Spawns[perm[i]].Add(Vec3{dx, dy, dz})}
	}

	// Per-course radius: a course (e.g. vertical@v4) may author for a specific
	// ball size and set Course.Radius; zero falls back to the engine default so
	// legacy courses keep marbleRadius and their goldens unchanged.
	radius := course.Radius
	if radius == 0 {
		radius = marbleRadius
	}

	world := &World{
		Gravity:     course.Gravity,
		Colliders:   course.Colliders,
		Bodies:      bodies,
		Radius:      radius,
		Restitution: courseRestitution,
		Friction:    courseFriction,
		Drag:        course.Drag,
		Dynamics:    course.Dynamics,
	}

	tracker := newGateTracker(course.Gates, n)
	numGates := len(course.Gates)
	maxProg := make([]float64, n)
	momentum := make([]float64, n)

	// done[i] latches once marble i crosses the final gate; frozen[i] captures its
	// finish-line position at that moment. These drive rendering only — the
	// physics state (world.Bodies) keeps integrating untouched, so Finish/
	// Checkpoints and native==wasm determinism are unaffected. Without this, a
	// finished marble keeps falling under gravity off the end of the course (down
	// to y ~ -365), and the renderer's chase camera follows it into the void.
	done := make([]bool, n)
	frozen := make([]Vec3, n)

	timeline := make([]Frame, 0, courseMaxSteps/courseSampleEvery+1)

	for step := 0; step < courseMaxSteps && !allFinished(tracker, numGates); step++ {
		// Count how many marbles have already finished (integer-only, no RNG, no
		// floats), so the catch-up boost can arm once the podium — the top 3 — is
		// decided. This reflects the PREVIOUS step's latches, so the boost turns on
		// the step AFTER the 3rd marble finishes: the leaders' trajectory (and the
		// frames up to their finish) are untouched, only the trailers are hurried.
		finished := 0
		for i := 0; i < n; i++ {
			if tracker.next[i] >= numGates {
				finished++
			}
		}

		// Per-step forces: an AR(1) momentum streak (1 RNG draw/marble, always)
		// plus a form bias, applied along the local centerline tangent, with a
		// little of the momentum spilled sideways for visual scatter.
		for i := 0; i < n; i++ {
			r := rng.Float64()
			momentum[i] = momentum[i]*momentumDecay + (2*r-1)*momentumKick
			if tracker.next[i] >= numGates {
				continue // finished marbles still drew r; they just stop steering
			}
			tan := course.Centerline.TangentAt(world.Bodies[i].Pos)
			lateral := tan.Cross(Vec3{0, 1, 0}).Normalize()
			along := formAssist*float64(desc.Forms[i]) + momentum[i]
			world.Bodies[i].Vel = world.Bodies[i].Vel.
				Add(tan.Scale(along * dt)).
				Add(lateral.Scale(momentum[i] * lateralScale * dt))

			// Minimum down-course speed (opt-in via Course.MinRollSpeed): top the
			// along-tangent component up to MinRollSpeed·max(0,-tan.Y) — the local
			// descent sinθ (tan is unit, so -tan.Y is exactly sin of the descent
			// angle) — so a marble never crawls slower than it would freely roll
			// down the actual slope. The top-up adds only along tan, leaving the
			// lateral/normal motion (and thus the line a marble holds) untouched.
			// Only + - * / are used, so native stays bit-identical to the wasm
			// verifier. Zero (legacy courses) skips this entirely — goldens intact.
			if course.MinRollSpeed > 0 {
				s := -tan.Y
				if s < 0 {
					s = 0 // no floor on the brief uphills (seesaw pop-ups, funnel walls)
				}
				vMin := course.MinRollSpeed * s
				// Once the podium is decided, lift the floor for the trailers so they
				// hurry to the line (SP9 #38). The catch-up adds a FLAT down-course floor
				// (CatchupGain·MinRollSpeed, independent of slope) and takes the max with
				// the slope floor above. This is deliberate: trailers dawdle on the
				// shallow/flat stretches — exactly where the slope floor (∝ sinθ) is ~0 —
				// so a flat floor is what actually hurries them. And because it's a max
				// (not a multiplier on sinθ), it adds NOTHING on steep drops, where over-
				// speeding only flung trailers into the next funnel/wall and reshuffled
				// collisions, occasionally finishing one LATER than v5. CatchupGain==0
				// (legacy/v5 courses) skips this branch entirely, so they keep the exact
				// same path and golden. Only + - * and a compare, so native stays
				// bit-identical to the wasm verifier.
				if course.CatchupGain > 0 && finished >= 3 {
					flat := course.MinRollSpeed * course.CatchupGain
					if flat > vMin {
						vMin = flat
					}
				}
				vAlong := world.Bodies[i].Vel.Dot(tan)
				if course.RecoveryTimeS > 0 {
					// SP9 #58 soft recovery (vertical@v7, Vlad msg 1088). Instead of an
					// instantaneous clamp to vMin, the floor is the linear ramp from
					// RecoveryStartV → vMin over RecoveryTimeS seconds. A real impulse
					// (collision/friction kick) drops vAlong between ticks by more than
					// pV7ImpulseDrop — that arms recovery from the new vAlong. Outside
					// the recovery window the effective floor equals vMin, i.e. the
					// v5/v6 hard-clamp behavior, so steady-state pacing is unchanged
					// (just doubled, since vertical@v7 sets MinRollSpeed = 10 vs v5/v6's
					// 5). Spawn (zero-init) leaves RecoveryStartT == 0, which the
					// "elapsed >= RecoveryTimeS" branch treats as "no active recovery"
					// — so the first-tick spin-up still hard-clamps to vMin (Vlad asked
					// for recovery AFTER an impact, not a generic ramp from a
					// standstill).
					tNow := float64(step) * dt
					if vAlong < world.Bodies[i].VAlongPrev-pV7ImpulseDrop {
						world.Bodies[i].RecoveryStartV = vAlong
						world.Bodies[i].RecoveryStartT = tNow
					}
					effFloor := vMin
					if world.Bodies[i].RecoveryStartT > 0 {
						elapsed := tNow - world.Bodies[i].RecoveryStartT
						if elapsed < course.RecoveryTimeS {
							progress := elapsed / course.RecoveryTimeS
							effFloor = world.Bodies[i].RecoveryStartV + progress*(vMin-world.Bodies[i].RecoveryStartV)
						}
					}
					if vAlong < effFloor {
						world.Bodies[i].Vel = world.Bodies[i].Vel.Add(tan.Scale(effFloor - vAlong))
						vAlong = effFloor
					}
					world.Bodies[i].VAlongPrev = vAlong
				} else if vAlong < vMin {
					world.Bodies[i].Vel = world.Bodies[i].Vel.Add(tan.Scale(vMin - vAlong))
				}
			}
		}

		world.Step(dt)

		prog := make([]float64, n)
		for i := 0; i < n; i++ {
			prog[i] = course.Centerline.Progress(world.Bodies[i].Pos)
			if prog[i] > maxProg[i] {
				maxProg[i] = prog[i]
			}
		}
		tracker.update(prog)

		// Latch finishers and freeze their render position at the line.
		for i := 0; i < n; i++ {
			if !done[i] && tracker.next[i] >= numGates {
				done[i] = true
				frozen[i] = world.Bodies[i].Pos
			}
		}

		if step%courseSampleEvery == 0 {
			timeline = append(timeline, courseFrame(float64(step)*dt, prog, maxProg, world.Bodies, done, frozen, course.Dynamics))
		}
	}

	cpOrder := finalizeGates(tracker.order, maxProg, numGates, n)

	return Outcome{
		Finish:      cpOrder[numGates-1],
		Checkpoints: cpOrder,
		Timeline:    timeline,
	}, nil
}

// allFinished reports whether every marble has crossed the final gate.
func allFinished(t *gateTracker, numGates int) bool {
	for _, next := range t.next {
		if next < numGates {
			return false
		}
	}
	return true
}

// courseFrame builds a playback frame from current progress and 3D positions.
// A finished marble (done[i]) is rendered at its frozen finish-line position and
// its monotonic max progress, so the replay shows it resting at the line rather
// than falling off the end of the course; live marbles use their current pos and
// instantaneous progress.
func courseFrame(t float64, prog, maxProg []float64, bodies []Body, done []bool, frozen []Vec3, dynamics []DynamicCollider) Frame {
	fr := Frame{T: t, Positions: make([]float64, len(bodies)), Points: make([][3]float64, len(bodies))}
	for i, b := range bodies {
		if done[i] {
			fr.Positions[i] = maxProg[i]
			fr.Points[i] = [3]float64{frozen[i].X, frozen[i].Y, frozen[i].Z}
			continue
		}
		fr.Positions[i] = prog[i]
		fr.Points[i] = [3]float64{b.Pos.X, b.Pos.Y, b.Pos.Z}
	}
	// Dynamic-node render state at this frame's time, for playback. Sampled at
	// the frame timestamp so node motion stays in lockstep with marble points.
	if len(dynamics) > 0 {
		fr.Nodes = make([]NodeState, len(dynamics))
		for i, dc := range dynamics {
			fr.Nodes[i] = dc.Render(t)
		}
	}
	return fr
}

// finalizeGates guarantees every gate ranks all marbles exactly once: marbles
// that crossed keep their observed order; any that never reached a gate are
// appended ranked by max progress (desc) then MarbleID (asc).
func finalizeGates(order [][]domain.MarbleID, maxProg []float64, numGates, n int) [][]domain.MarbleID {
	result := make([][]domain.MarbleID, numGates)
	for g := 0; g < numGates; g++ {
		seen := make([]bool, n+1)
		result[g] = append(result[g], order[g]...)
		for _, m := range order[g] {
			seen[m] = true
		}
		var rest []crossing
		for i := 0; i < n; i++ {
			if !seen[domain.MarbleID(i+1)] {
				rest = append(rest, crossing{marble: domain.MarbleID(i + 1), pos: maxProg[i]})
			}
		}
		sort.Slice(rest, func(a, b int) bool {
			if rest[a].pos != rest[b].pos {
				return rest[a].pos > rest[b].pos
			}
			return rest[a].marble < rest[b].marble
		})
		for _, c := range rest {
			result[g] = append(result[g], c.marble)
		}
	}
	return result
}
