import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildProgressTrack, computeLeadAheadRig, computeRig, finaleLookBlend, finaleOrbit, progressAndTangent, smoothstep, troughFraming } from "./cameraRig";

// A straight-ish descending course: marches +Z, drops -Y, so arc length grows
// monotonically with index.
const centerline: [number, number, number][] = [
  [0, 0, 0],
  [0, -2, 10],
  [0, -4, 20],
  [0, -6, 30],
  [0, -8, 40],
];

describe("buildProgressTrack", () => {
  it("accumulates arc length and reports the total", () => {
    const t = buildProgressTrack(centerline);
    expect(t.cum[0]).toBe(0);
    expect(t.cum[1]).toBeCloseTo(Math.hypot(2, 10));
    expect(t.total).toBeGreaterThan(t.cum[1]);
    expect(t.total).toBeCloseTo(t.cum[t.cum.length - 1]);
  });
});

describe("progressAndTangent", () => {
  it("maps a position to its nearest centreline arc length", () => {
    const t = buildProgressTrack(centerline);
    const near = progressAndTangent(t, new THREE.Vector3(0, -4, 20));
    expect(near.progress).toBeCloseTo(t.cum[2]);
    // tangent points down-course: forward +Z and downward -Y.
    expect(near.tangent.z).toBeGreaterThan(0);
    expect(near.tangent.y).toBeLessThan(0);
  });
});

describe("smoothstep", () => {
  it("clamps and eases", () => {
    expect(smoothstep(0, 10, -5)).toBe(0);
    expect(smoothstep(0, 10, 15)).toBe(1);
    expect(smoothstep(0, 10, 5)).toBeCloseTo(0.5);
  });
});

describe("computeRig", () => {
  const track = buildProgressTrack(centerline);

  it("returns null when nothing is visible", () => {
    expect(computeRig([], track)).toBeNull();
  });

  it("frames a bunched field from high above (top-down, weight≈0)", () => {
    // All marbles clustered near the start on a gentle early slope.
    const pack = [
      new THREE.Vector3(0.5, 0, 1),
      new THREE.Vector3(-0.5, 0, 1.5),
      new THREE.Vector3(0.2, 0, 2),
    ];
    const rig = computeRig(pack, track)!;
    expect(rig.weight).toBeLessThan(0.25);
    // High camera above the pack.
    expect(rig.position.y).toBeGreaterThan(15);
  });

  it("cuts to the angled chase when the field is strung out (weight→1)", () => {
    const strung = [
      new THREE.Vector3(0, 0, 1), // tail near start
      new THREE.Vector3(0, -8, 40), // leader near the end
    ];
    const rig = computeRig(strung, track)!;
    expect(rig.weight).toBeGreaterThan(0.9);
  });

  it("focuses near the leader, not the geometric centroid", () => {
    const strung = [
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, -8, 40),
    ];
    const rig = computeRig(strung, track)!;
    // Chase looks ahead of the leader (further down-course than the midpoint).
    expect(rig.look.z).toBeGreaterThan(20);
  });

  it("turns around at the finish: sits past the line and looks back up-course at the field", () => {
    // Leader hard at the finish (last centreline point) so the finish framing is
    // fully engaged, with a marble strung up-course. The turnaround must sit just
    // PAST the finish (down-course of the leader) and look back at the field
    // centroid so the incoming marbles are all on screen — NOT a far lateral
    // broadside (Vlad rejected that, SP9 D-C).
    const pack = [
      new THREE.Vector3(0, -2, 12), // up-course
      new THREE.Vector3(0, -8, 40), // leader at the finish line
    ];
    const rig = computeRig(pack, track)!;
    const centroid = new THREE.Vector3(0, -5, 26); // mean of the two positions
    // Looks back at the field centroid (the middle of the arriving field).
    expect(rig.look.x).toBeCloseTo(centroid.x, 4);
    expect(rig.look.y).toBeCloseTo(centroid.y, 4);
    expect(rig.look.z).toBeCloseTo(centroid.z, 4);
    // Sits DOWN-COURSE of the leader (z past the finish) so it faces the oncoming pack.
    expect(rig.position.z).toBeGreaterThan(40);
    // It is a down-course boom on the course axis, NOT a lateral broadside: the
    // along-course offset dominates and there is essentially no sideways standoff.
    const lateral = Math.abs(rig.position.x - centroid.x);
    const alongCourse = Math.abs(rig.position.z - centroid.z);
    expect(lateral).toBeLessThan(1);
    expect(alongCourse).toBeGreaterThan(lateral);
  });

  it("finish turnaround does NOT dive below the leader on a near-vertical funnel descent (SP9 #144)", () => {
    // Vlad msg 1478: on vertical@v4+ the centreline plunges into a near-vertical
    // funnel before the line; leaderTangent.y ≈ -1 over the last few percent.
    // Pre-fix the finish blend was `leader + tangent*12 + UP*5`, which sank the
    // camera ~7u below the leader when the tangent pointed straight down — under
    // the chute floor, exactly the artifact Vlad reported. The fix uses the
    // horizontal projection of the tangent (matching finaleFraming's dirH) so
    // the boom stays at leader.y + 5, never beneath the track.
    const verticalFinishCenterline: [number, number, number][] = [
      [0, 0, 0],
      [0, -2, 10],
      [0, -4, 20],
      // Final segment plunges almost straight down: 20u drop over 1u of Z so the
      // tangent is dominated by -Y (the steep funnel mouth on the production
      // tracks; v12 finish funnel is geometrically similar).
      [0, -24, 21],
    ];
    const steepTrack = buildProgressTrack(verticalFinishCenterline);
    const pack = [
      new THREE.Vector3(0, -8, 18), // up-course straggler
      new THREE.Vector3(0, -24, 21), // leader at the finish, still on the steep tangent
    ];
    const rig = computeRig(pack, steepTrack)!;
    // The finish blend must NOT put the camera below the leader on the steep
    // tangent — that is the production bug. Pre-fix this expectation failed
    // by ~7u; post-fix camera.y = leader.y + (≈5 from UP·5) regardless.
    expect(rig.position.y).toBeGreaterThanOrEqual(pack[1].y);
    // And specifically: the only Y contribution to the finish pose comes from
    // UP*5, so the camera sits ~5u above the leader (the boom-up amount).
    expect(rig.position.y).toBeGreaterThan(pack[1].y + 1);
  });
});

describe("finaleOrbit", () => {
  // Phase A keeps the leader (winner) dead-centre while the camera swings from
  // behind it (orbitT=0) around the flank to in front of it (orbitT=1), so the
  // winner never leaves frame as it drops onto the podium (SP9 #41).
  const leader: [number, number, number] = [3, -60, 40];
  const downDir: [number, number, number] = [0, 0, 1]; // down-course +Z
  const radius = 12;
  const height = 6;

  it("always looks exactly at the leader", () => {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const { look } = finaleOrbit(leader, downDir, radius, height, t);
      expect(look.x).toBeCloseTo(leader[0], 6);
      expect(look.y).toBeCloseTo(leader[1], 6);
      expect(look.z).toBeCloseTo(leader[2], 6);
    }
  });

  it("keeps a constant horizontal radius and height above the leader", () => {
    for (const t of [0, 0.3, 0.6, 1]) {
      const { position } = finaleOrbit(leader, downDir, radius, height, t);
      const dx = position.x - leader[0];
      const dz = position.z - leader[2];
      expect(Math.hypot(dx, dz)).toBeCloseTo(radius, 5);
      expect(position.y - leader[1]).toBeCloseTo(height, 6);
    }
  });

  it("starts behind the leader (up-course) and ends in front (down-course)", () => {
    const behind = finaleOrbit(leader, downDir, radius, height, 0).position;
    // Behind = up-course of the leader: smaller z than the leader for downDir=+Z.
    expect(behind.z).toBeLessThan(leader[2]);
    const front = finaleOrbit(leader, downDir, radius, height, 1).position;
    // In front = down-course: larger z, so the camera has swung to face the podium.
    expect(front.z).toBeGreaterThan(leader[2]);
  });

  it("clamps orbitT to [0,1] so a runaway progress value can't spin the camera", () => {
    const past = finaleOrbit(leader, downDir, radius, height, 5).position;
    const end = finaleOrbit(leader, downDir, radius, height, 1).position;
    expect(past.x).toBeCloseTo(end.x, 6);
    expect(past.z).toBeCloseTo(end.z, 6);
  });
});

describe("troughFraming", () => {
  // Phase B of the SP9 #43–#45 finale: an end-on shot of the iris → wire-rail
  // column with the LIP (winner) on the viewer's RIGHT, matching Standings panel
  // order. The wire lies PERPENDICULAR to the descent (SP9 #43 — Vlad msg 1029)
  // and spans ±halfWidth along side; for downDir=+Z the wire axis is +X.
  const radius = 0.8;
  const fovDeg = 50;
  const aspect = 706 / 460; // production canvas
  // A finish heading straight down +Z, ending well below the start. The iris
  // funnel-drops 2u into the spout; then the wire rail covers the rest of the
  // `descent` span as a FLAT-bottom U — BOTH endpoints sit at yBot (SP9 #47,
  // Vlad msg 1040). halfWidth = 4.5 (= sim's vFloorWidth/2 = 9/2).
  const end: [number, number, number] = [3, -60, 40];
  const downDir: [number, number, number] = [0, 0, 1];
  const funnelDrop = 2;
  const descent = 4;
  const halfWidth = 4.5;
  const yBot = end[1] - funnelDrop - descent;
  // entry = wire's LEFT end (at −halfWidth along +side = −X, at yBot).
  const entry: [number, number, number] = [end[0] - halfWidth, yBot, end[2]];
  // lip = wire's RIGHT end (at +halfWidth, also at yBot — flat horizontal run).
  const lip: [number, number, number] = [end[0] + halfWidth, yBot, end[2]];
  const input = { entry, lip, mouth: end, downDir, marbleRadius: radius, fovDeg, aspect };

  const frame = troughFraming(input);

  const cam = new THREE.PerspectiveCamera(fovDeg, aspect, 0.1, 1000);
  cam.position.copy(frame.position);
  cam.lookAt(frame.look);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();

  it("keeps the iris mouth, the wire's left end, the lip and the floor on screen", () => {
    const corners = {
      irisMouth: new THREE.Vector3(...end),
      wireLeft: new THREE.Vector3(...entry),
      lip: new THREE.Vector3(...lip),
      floorAtMid: new THREE.Vector3(
        (entry[0] + lip[0]) / 2,
        yBot - radius,
        (entry[2] + lip[2]) / 2,
      ),
    };
    for (const [name, p] of Object.entries(corners)) {
      const ndc = p.clone().project(cam);
      expect(ndc.z, `${name} in front of camera`).toBeLessThan(1);
      expect(Math.abs(ndc.x), `${name} within horizontal frame`).toBeLessThan(0.98);
      expect(Math.abs(ndc.y), `${name} within vertical frame`).toBeLessThan(0.98);
    }
  });

  it("places the lip on the viewer's right and the wire's left end on the left (winner reads right)", () => {
    // Standings panel shows the winner rightmost (CSS row-reverse); the wire
    // shot must match that so the 3D and the panel agree at a glance (Vlad SP9).
    // The wire's LEFT end is at −side, the mouth at 0, the lip at +side → in NDC
    // they land LEFT, CENTRE, RIGHT respectively.
    const ndcLip = new THREE.Vector3(...lip).project(cam);
    const ndcEntry = new THREE.Vector3(...entry).project(cam);
    const ndcMouth = new THREE.Vector3(...end).project(cam);
    expect(ndcLip.x).toBeGreaterThan(0); // right of centre
    expect(ndcEntry.x).toBeLessThan(0); // left of centre
    expect(ndcLip.x).toBeGreaterThan(ndcMouth.x);
    expect(ndcMouth.x).toBeGreaterThan(ndcEntry.x);
  });

  it("(SP9 #55+#56) lands the lip on the RIGHT and BELOW centre (Vlad msgs 1077, 1083)", () => {
    // SP9 #55 (msg 1077) put the lip in the deep bottom-right corner via a
    // target-NDC rotation. SP9 #56 (msg 1083 — «давай чуть влево переместим
    // изображение») walked TARGET_LIP_NDC_X back from 0.75 → 0.60 so the iris
    // (rigidly coupled at mouth.NDC.x = TARGET_LIP_NDC_X − lipNdcXCentred)
    // lands near canvas centre. Lip therefore still reads as bottom-right of
    // frame, just no longer corner-pinned. Assertion: lip strictly right of
    // centre AND strictly below centre, with comfortable margins so casual
    // tweaks don't break the test but a regression to centred framing would.
    const ndcLip = new THREE.Vector3(...lip).project(cam);
    expect(ndcLip.x).toBeGreaterThan(0.35); // visibly right of centre
    expect(ndcLip.y).toBeLessThan(-0.20); // visibly below centre
    // Mouth (iris funnel) sits at the column's side-mid. After SP9 #56 it
    // should land NEAR the horizontal centre and well ABOVE the lip vertically
    // (the floor sits ~6u below the mouth in world).
    const ndcMouth = new THREE.Vector3(...end).project(cam);
    expect(ndcMouth.x).toBeLessThan(ndcLip.x); // left of the lip
    expect(ndcMouth.y).toBeGreaterThan(ndcLip.y + 0.5);
  });

  it("(SP9 #56) lands the IRIS MOUTH near the canvas horizontal centre (Vlad msg 1083)", () => {
    // Vlad msg 1083 + red-arrow image: «финальное отверстие для шаров был
    // ближе к центру игровой зоны». TARGET_LIP_NDC_X = 0.60 is chosen so the
    // iris mouth projects to NDC.x ≈ +0.02 for the production geometry
    // (lipNdcXCentred ≈ 0.577 → ndcShiftX = 0.023). Allow ±0.15 so geometry
    // tweaks have some headroom but a regression that re-pushes the iris to
    // the right (e.g. raising TARGET_LIP_NDC_X back to 0.75) would fail.
    const ndcMouth = new THREE.Vector3(...end).project(cam);
    expect(Math.abs(ndcMouth.x)).toBeLessThan(0.15);
  });

  it("(SP9 #55) shows the WHOLE finish zone within the frame (Vlad msg 1078)", () => {
    // After the target-NDC rotation that lands the lip in the bottom-right
    // corner, the opposite corner (floor at sideMid) ends up the closest to
    // the OPPOSITE frame edge — at ~NDC.y -0.93 for these proportions. We
    // assert nothing clips (|NDC| < 0.99) and the floor specifically stays
    // off the absolute bottom edge with at least 5% slack.
    const corners = {
      irisMouth: new THREE.Vector3(...end),
      wireLeft: new THREE.Vector3(...entry),
      lip: new THREE.Vector3(...lip),
      floorAtMid: new THREE.Vector3(
        (entry[0] + lip[0]) / 2,
        yBot - radius,
        (entry[2] + lip[2]) / 2,
      ),
    };
    for (const [name, p] of Object.entries(corners)) {
      const ndc = p.clone().project(cam);
      expect(ndc.z, `${name} in front of camera`).toBeLessThan(1);
      expect(Math.abs(ndc.x), `${name} not clipped horizontally`).toBeLessThan(0.99);
      expect(Math.abs(ndc.y), `${name} not clipped vertically`).toBeLessThan(0.99);
    }
    const floor = corners.floorAtMid.clone().project(cam);
    expect(floor.y, "floor not crushed against bottom edge").toBeGreaterThan(-0.95);
  });

  it("stands on the +flat flank (down-course past the funnel, not lateral to the wire)", () => {
    // The camera must NOT sit along ±side (that would broadside the wire);
    // for downDir=+Z, flat=+Z, so the +flat flank means +Z past the iris mouth.
    // Camera z must be strictly greater than the wire's centre z by a meaningful
    // margin, and the lateral X offset from the centre must stay small relative
    // to that down-course standoff.
    const midX = (entry[0] + lip[0]) / 2;
    const midZ = (entry[2] + lip[2]) / 2;
    const downCourse = frame.position.z - midZ; // +ve when camera is +flat of midpoint
    const lateral = Math.abs(frame.position.x - midX);
    expect(downCourse).toBeGreaterThan(5); // genuinely down-course of the funnel
    expect(lateral).toBeLessThan(downCourse); // not a side-on broadside
  });
});

describe("finaleLookBlend", () => {
  // SP9 #57 (Vlad msg 1107): the Phase A→B handoff must not snap the lookTarget
  // off the still-rolling leader. finaleLookBlend returns leader at settledness=0
  // and the static trough look at settledness=1, with a linear blend in between.
  const leader: [number, number, number] = [3, -60, 40];
  const staticLook = new THREE.Vector3(-5, -55, 35);

  it("looks exactly at the leader at the moment of finish (settledness=0)", () => {
    const look = finaleLookBlend(leader, staticLook, 0);
    expect(look.x).toBeCloseTo(leader[0], 6);
    expect(look.y).toBeCloseTo(leader[1], 6);
    expect(look.z).toBeCloseTo(leader[2], 6);
  });

  it("looks exactly at the static trough framing once leader is settled (settledness=1)", () => {
    const look = finaleLookBlend(leader, staticLook, 1);
    expect(look.x).toBeCloseTo(staticLook.x, 6);
    expect(look.y).toBeCloseTo(staticLook.y, 6);
    expect(look.z).toBeCloseTo(staticLook.z, 6);
  });

  it("interpolates linearly through the settling window", () => {
    const look = finaleLookBlend(leader, staticLook, 0.5);
    expect(look.x).toBeCloseTo((leader[0] + staticLook.x) / 2, 6);
    expect(look.y).toBeCloseTo((leader[1] + staticLook.y) / 2, 6);
    expect(look.z).toBeCloseTo((leader[2] + staticLook.z) / 2, 6);
  });

  it("clamps settledness to [0,1] so a runaway value can't extrapolate past either endpoint", () => {
    const past = finaleLookBlend(leader, staticLook, 5);
    expect(past.x).toBeCloseTo(staticLook.x, 6);
    const before = finaleLookBlend(leader, staticLook, -2);
    expect(before.x).toBeCloseTo(leader[0], 6);
  });

  it("does not mutate the staticLook input (helper allocates a fresh vector)", () => {
    const before = staticLook.clone();
    finaleLookBlend(leader, staticLook, 0.3);
    expect(staticLook.x).toBeCloseTo(before.x, 6);
    expect(staticLook.y).toBeCloseTo(before.y, 6);
    expect(staticLook.z).toBeCloseTo(before.z, 6);
  });
});

describe("computeLeadAheadRig (Vlad msg 2090 — camera leads in front, looks back)", () => {
  const track = buildProgressTrack(centerline);

  it("returns null for no marbles", () => {
    expect(computeLeadAheadRig([], track)).toBeNull();
  });

  it("sits DOWN-COURSE of the leader (ahead) and looks BACK up-course", () => {
    // pack along the descending +Z course; leader furthest along
    const pack = [new THREE.Vector3(0, -6, 30), new THREE.Vector3(0, -4, 20), new THREE.Vector3(0, -2, 10)];
    const leader = pack[0];
    const rig = computeLeadAheadRig(pack, track)!;
    // camera is ahead (further +Z down-course) of the leader
    expect(rig.position.z).toBeGreaterThan(leader.z);
    // camera is above the leader
    expect(rig.position.y).toBeGreaterThan(leader.y);
    // the look point is up-course of the camera (camera faces back toward the field)
    expect(rig.look.z).toBeLessThan(rig.position.z);
    // and it looks roughly at the leader/field, not far past the camera
    expect(rig.look.z).toBeLessThanOrEqual(leader.z + 1e-6);
  });
});
