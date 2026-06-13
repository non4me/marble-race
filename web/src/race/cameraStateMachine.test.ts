import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  advanceCameraSM,
  type CameraSM,
  type CameraState,
  drumFocusFrame,
  DRUM_FOCUS_LOOK,
  DRUM_FOCUS_POS,
  effectiveLerp,
  ENSEMBLE_DURATION_S,
  newCameraFrame,
  newCameraSM,
  pickCameraState,
  RELEASE_PAN_LEAD_S,
  releasePanFrame,
  SNAP_LERP,
  SNAP_MS,
  startEnsembleFrame,
  STEADY_LERP,
} from "./cameraStateMachine";
import { DOOR_OPEN_AT } from "./drumScene";

// DEFAULT_CTX: an "everything is quiet" context — finale not active, NOT in
// pre-race, race elapsed = 0. Individual tests override only what they care
// about so the assertion line names the only signal under test.
const DEFAULT_CTX = {
  inPreRace: false,
  releaseElapsedS: -1,
  raceElapsedS: 0,
  finaleActive: false,
};

describe("pickCameraState", () => {
  it("DRUM_FOCUS — SCHEDULED / BO / early BC (stir phase)", () => {
    expect(pickCameraState({ ...DEFAULT_CTX, inPreRace: true })).toBe("DRUM_FOCUS");
    // Early BC — well inside the stir phase, lead window not yet open.
    expect(
      pickCameraState({
        ...DEFAULT_CTX,
        inPreRace: true,
        releaseElapsedS: DOOR_OPEN_AT - RELEASE_PAN_LEAD_S - 1,
      }),
    ).toBe("DRUM_FOCUS");
  });

  it("RELEASE_PAN — starts RELEASE_PAN_LEAD_S before DOOR_OPEN_AT", () => {
    // Just BEFORE the lead window opens: still drum-focus.
    expect(
      pickCameraState({
        ...DEFAULT_CTX,
        inPreRace: true,
        releaseElapsedS: DOOR_OPEN_AT - RELEASE_PAN_LEAD_S - 0.01,
      }),
    ).toBe("DRUM_FOCUS");
    // Exactly at the lead window: pan begins.
    expect(
      pickCameraState({
        ...DEFAULT_CTX,
        inPreRace: true,
        releaseElapsedS: DOOR_OPEN_AT - RELEASE_PAN_LEAD_S,
      }),
    ).toBe("RELEASE_PAN");
    // Well past door open: still pan (no other pre-race state to advance to).
    expect(
      pickCameraState({ ...DEFAULT_CTX, inPreRace: true, releaseElapsedS: 29 }),
    ).toBe("RELEASE_PAN");
  });

  it("START_ENSEMBLE — first ENSEMBLE_DURATION_S seconds of RACING", () => {
    expect(pickCameraState({ ...DEFAULT_CTX, raceElapsedS: 0 })).toBe("START_ENSEMBLE");
    expect(
      pickCameraState({ ...DEFAULT_CTX, raceElapsedS: ENSEMBLE_DURATION_S - 0.01 }),
    ).toBe("START_ENSEMBLE");
  });

  it("LEAD_TRACK — RACING after ensemble window closes", () => {
    expect(pickCameraState({ ...DEFAULT_CTX, raceElapsedS: ENSEMBLE_DURATION_S })).toBe(
      "LEAD_TRACK",
    );
    expect(pickCameraState({ ...DEFAULT_CTX, raceElapsedS: 30 })).toBe("LEAD_TRACK");
  });

  it("FINALE_PODIUM short-circuits regardless of other signals", () => {
    expect(
      pickCameraState({ ...DEFAULT_CTX, finaleActive: true, inPreRace: true }),
    ).toBe("FINALE_PODIUM");
    expect(
      pickCameraState({ ...DEFAULT_CTX, finaleActive: true, raceElapsedS: 2 }),
    ).toBe("FINALE_PODIUM");
    expect(
      pickCameraState({ ...DEFAULT_CTX, finaleActive: true, raceElapsedS: 60 }),
    ).toBe("FINALE_PODIUM");
  });
});

describe("advanceCameraSM", () => {
  it("idempotent when next equals current", () => {
    const sm: CameraSM = newCameraSM("LEAD_TRACK");
    sm.enteredMs = 12345;
    advanceCameraSM(sm, "LEAD_TRACK", 99999);
    expect(sm.enteredMs).toBe(12345); // not bumped — same state
  });

  it("resets enteredMs on state change", () => {
    const sm: CameraSM = newCameraSM("DRUM_FOCUS");
    advanceCameraSM(sm, "RELEASE_PAN", 5000);
    expect(sm.current).toBe("RELEASE_PAN");
    expect(sm.enteredMs).toBe(5000);
    advanceCameraSM(sm, "START_ENSEMBLE", 8000);
    expect(sm.current).toBe("START_ENSEMBLE");
    expect(sm.enteredMs).toBe(8000);
  });
});

describe("effectiveLerp", () => {
  it("steady at construction — enteredMs=0 reads as long-settled", () => {
    const sm = newCameraSM("LEAD_TRACK");
    // enteredMs=0 → snapT clamps to 1 → ease=1 → eff = STEADY_LERP.
    expect(effectiveLerp(sm, 1000)).toBeCloseTo(STEADY_LERP.LEAD_TRACK);
  });

  it("SNAP_LERP at state entry, smoothsteps to STEADY_LERP over SNAP_MS", () => {
    const sm = newCameraSM("DRUM_FOCUS");
    advanceCameraSM(sm, "RELEASE_PAN", 10_000);
    // First frame after change: snapT=0 → ease=0 → eff = SNAP_LERP.
    expect(effectiveLerp(sm, 10_000)).toBeCloseTo(SNAP_LERP);
    // Midway through the SNAP envelope: bias toward midpoint.
    const mid = effectiveLerp(sm, 10_000 + SNAP_MS / 2);
    expect(mid).toBeLessThan(SNAP_LERP);
    expect(mid).toBeGreaterThan(STEADY_LERP.RELEASE_PAN);
    // Past SNAP_MS: back to steady.
    expect(effectiveLerp(sm, 10_000 + SNAP_MS)).toBeCloseTo(STEADY_LERP.RELEASE_PAN);
    expect(effectiveLerp(sm, 10_000 + SNAP_MS * 5)).toBeCloseTo(
      STEADY_LERP.RELEASE_PAN,
    );
  });

  it("each state's steady-state lerp is reachable", () => {
    const states: CameraState[] = [
      "DRUM_FOCUS",
      "RELEASE_PAN",
      "START_ENSEMBLE",
      "LEAD_TRACK",
      "FINALE_PODIUM",
    ];
    for (const s of states) {
      const sm = newCameraSM(s);
      advanceCameraSM(sm, s, 1000); // no-op (same state), still steady
      // enteredMs stays 0 (no-op) → reads as long-settled → STEADY_LERP[s].
      expect(effectiveLerp(sm, 2000)).toBeCloseTo(STEADY_LERP[s]);
    }
  });
});

describe("drumFocusFrame", () => {
  it("produces the LotteryIntro framing exactly", () => {
    const f = drumFocusFrame(newCameraFrame());
    expect(f.position.x).toBe(DRUM_FOCUS_POS[0]);
    expect(f.position.y).toBe(DRUM_FOCUS_POS[1]);
    expect(f.position.z).toBe(DRUM_FOCUS_POS[2]);
    expect(f.look.x).toBe(DRUM_FOCUS_LOOK[0]);
    expect(f.look.y).toBe(DRUM_FOCUS_LOOK[1]);
    expect(f.look.z).toBe(DRUM_FOCUS_LOOK[2]);
  });
});

describe("releasePanFrame", () => {
  it("returns drum framing before the pan window opens", () => {
    const f = releasePanFrame(0, newCameraFrame());
    expect(f.position.z).toBe(DRUM_FOCUS_POS[2]); // no Z push yet
    expect(f.position.y).toBe(DRUM_FOCUS_POS[1]); // no Y dolly yet
    expect(f.look.y).toBe(DRUM_FOCUS_LOOK[1]); // look unchanged
  });

  it("eases away from drum framing once the lead window opens", () => {
    // Sample inside the pan duration: positions should drift from the drum
    // frame in the documented directions (+Z back, -Y dolly, -Y look drop).
    const f = releasePanFrame(DOOR_OPEN_AT - RELEASE_PAN_LEAD_S + 2, newCameraFrame());
    expect(f.position.z).toBeGreaterThan(DRUM_FOCUS_POS[2]);
    expect(f.position.y).toBeLessThan(DRUM_FOCUS_POS[1]);
    expect(f.look.y).toBeLessThan(DRUM_FOCUS_LOOK[1]);
  });

  it("saturates at full pan past the window — clamps, does not overshoot", () => {
    const f1 = releasePanFrame(DOOR_OPEN_AT + 100, newCameraFrame());
    const f2 = releasePanFrame(DOOR_OPEN_AT + 1000, newCameraFrame());
    expect(f1.position.z).toBeCloseTo(f2.position.z);
    expect(f1.position.y).toBeCloseTo(f2.position.y);
    expect(f1.look.y).toBeCloseTo(f2.look.y);
  });
});

describe("startEnsembleFrame", () => {
  it("falls back to drum framing when no marbles are visible", () => {
    const f = startEnsembleFrame([], newCameraFrame());
    const drum = drumFocusFrame(newCameraFrame());
    expect(f.position.x).toBe(drum.position.x);
    expect(f.position.z).toBe(drum.position.z);
    expect(f.look.y).toBe(drum.look.y);
  });

  it("places camera above-and-back of the centroid, looking at the centroid", () => {
    const marbles = [
      new THREE.Vector3(-5, -2, 1),
      new THREE.Vector3(5, -2, -1),
      new THREE.Vector3(-3, 0, 0),
      new THREE.Vector3(3, 0, 0),
    ];
    const f = startEnsembleFrame(marbles, newCameraFrame());
    // Centroid: x=0, y=-1, z=0.
    expect(f.look.x).toBeCloseTo(0);
    expect(f.look.y).toBeCloseTo(-1);
    expect(f.look.z).toBeCloseTo(0);
    // Camera is above (y > centroid y) and back (z > centroid z).
    expect(f.position.y).toBeGreaterThan(f.look.y);
    expect(f.position.z).toBeGreaterThan(f.look.z);
  });

  it("scales height with the marble cloud's bounding-box diagonal", () => {
    const tight = [
      new THREE.Vector3(-0.5, 0, 0),
      new THREE.Vector3(0.5, 0, 0),
    ];
    const wide = [
      new THREE.Vector3(-20, -8, -10),
      new THREE.Vector3(20, 8, 10),
    ];
    const tF = startEnsembleFrame(tight, newCameraFrame());
    const wF = startEnsembleFrame(wide, newCameraFrame());
    // Tight cluster hits the height floor; wide cloud sits much higher.
    expect(wF.position.y - wF.look.y).toBeGreaterThan(
      tF.position.y - tF.look.y,
    );
  });

  it("re-uses the provided out object (zero allocation per frame)", () => {
    const out = newCameraFrame();
    const r = startEnsembleFrame(
      [new THREE.Vector3(1, 2, 3)],
      out,
    );
    expect(r).toBe(out);
    expect(r.position).toBe(out.position);
    expect(r.look).toBe(out.look);
  });
});
