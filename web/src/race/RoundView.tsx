import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { Snapshot } from "../api/types";
import { useRoundStore } from "../store/roundStore";
import { marbleColor } from "./marbleColor";
import {
  acceleratedVirtualTime,
  buildPlaybackWarp,
  leaderFinishVirtualTime,
  normalizedFrameAt,
  type PlaybackWarp,
  raceStartFromElapsed,
  timelineDuration,
} from "./playback";

// SP9 #61 (Vlad msg 1111, 2026-05-23): the original ask was «как только пришел
// лидер - ускоряй все остальные шары и убирай припятствия что бы не затягивать
// финишь». The original fix compressed the post-leader stretch by 4× client-side
// because the server's RACING window was a static 100s while real races finish
// in 40-65s — the 35-60s straggler tail had to be compressed somewhere or the
// viewer stared at a near-finished field for half a minute.
//
// SP9 #115 (msg 1332) then moved the trim server-side: RACING now ends at
// outcome.Timeline[-1].T + 300ms, so the wall-clock window matches the actual
// race length. With SP9 #132's matching snapshot.race_ms fix, the client-side
// compression is OBSOLETE — playing the timeline at 1× wall-clock lands the
// last marble at the finish line exactly as the server transitions to SETTLED.
//
// SP9 #132 (Vlad msg 1388 — «финиш стал скомканым и шары портируются после
// того как докатился первый»): with the 4× boost still active the client
// compressed the tail anyway and ALSO ran into the cut-short RACING window —
// the two together made stragglers play at 2.25× speed and then teleport to
// the finish positions when the SETTLED snap arrived mid-compression. Setting
// the factor to 1 takes acceleratedVirtualTime's `boostFactor <= 1` early-exit
// so playback runs straight through scaledVirtualTime. The mechanism is kept
// (not deleted) so a future ask to revive any compression has a documented
// dial to turn rather than a code path to reconstruct.
const FINISH_BOOST_FACTOR = 1;
import { RaceErrorBoundary } from "./RaceErrorBoundary";
import { Standings } from "./Standings";
import { webglAvailable } from "./webgl";
import { PRE_RACE_STATES } from "./drumScene";

// three.js is heavy (~500KB), so the 3D renderer is split into its own chunk
// loaded only when a race actually carries 3D points. The 2D oval fallback
// never pays for it.
const Race3D = lazy(() => import("./Race3D").then((m) => ({ default: m.Race3D })));

// PRE_RACE_STATES (the rounds-between window where the lottery drum plays)
// is the canonical set from drumScene.ts — imported above so RoundView and
// Race3D agree on the same definition. RoundView uses it as a render guard
// for the 3D component during pre-race; Race3D uses it for drumOwnsFrame.
//
// VERTICAL_TRACK is the production 3D track id (vertical@vN, see
// deploy/docker-compose.castle.yml MARBLE_TRACK). Any round whose descriptor
// names this track will render through Race3D — including pre-race, where the
// timeline carrying `points` doesn't exist yet so has3D() can't help.
const VERTICAL_TRACK = "vertical";

// SP9 #80.6 (Phase A through Phase E, 2026-05-24, Vlad msg 1236 → 1275 →
// 1288): the pre-race lottery scene and the race playback now share one
// canvas, camera, and renderer (Race3D). The legacy LotteryIntro component
// — and its dedicated React tree swap at BC→RACING — was deleted in Phase E
// once the unified scene shipped end-to-end. Vlad's «должно быть видно как
// шары начинают старт прямо по треку» now reads through a single state flip
// inside Race3D, not a renderer handoff.

const STATE_LABELS: Record<string, string> = {
  IDLE: "Waiting for a round…",
  SCHEDULED: "Round scheduled",
  BETTING_OPEN: "Betting open",
  BETTING_CLOSED: "Betting closed",
  RACING: "Racing!",
  SETTLED: "Settled",
  VOID: "Round void",
  ARCHIVED: "Archived",
};

// drawRace paints the lanes and marbles for the given normalized positions
// (0..1). winner (1-based marble id, or 0) gets a highlighted lane.
function drawRace(ctx: CanvasRenderingContext2D, w: number, h: number, fracs: number[], winner: number): void {
  ctx.clearRect(0, 0, w, h);
  const count = fracs.length;
  if (count === 0) return;
  const padL = 44;
  const padR = 30;
  const trackW = w - padL - padR;
  const laneH = h / count;
  const r = Math.min(laneH * 0.32, 14);

  // finish line
  ctx.strokeStyle = "#ffffff55";
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(padL + trackW, 4);
  ctx.lineTo(padL + trackW, h - 4);
  ctx.stroke();
  ctx.setLineDash([]);

  for (let i = 0; i < count; i++) {
    const id = i + 1;
    const cy = laneH * i + laneH / 2;
    const cx = padL + fracs[i] * trackW;

    // lane separator + winner highlight
    if (id === winner) {
      ctx.fillStyle = "#facc1522";
      ctx.fillRect(0, laneH * i, w, laneH);
    }
    ctx.strokeStyle = "#ffffff14";
    ctx.beginPath();
    ctx.moveTo(0, laneH * (i + 1));
    ctx.lineTo(w, laneH * (i + 1));
    ctx.stroke();

    // lane label (marble id)
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(String(id), 8, cy);

    // marble
    ctx.beginPath();
    ctx.fillStyle = marbleColor(id, count);
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    if (id === winner) {
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.lineWidth = 1;
    }
  }
}

// virtualTimeFor maps real elapsed time onto the timeline's virtual seconds.
// During RACING it scales wall-clock elapsed across the server's RACING window
// (snap.race_ms) onto the full virtual timeline, identical to the server's
// in-running playback up until the leader plateaus — after which acceleratedVirtualTime
// compresses the remainder so the field clears fast (SP9 #61). `boostAt` is the
// leader-finish virtual time, memoized once per round_id by the caller because the
// timeline is delivered atomically and never changes within a round. Outside RACING
// the function holds at duration (the final frame).
function virtualTimeFor(
  snap: Snapshot | null,
  raceStartMs: number,
  boostAt: number | null,
  warp: PlaybackWarp | null,
): number {
  const tl = snap?.outcome?.timeline ?? [];
  const duration = timelineDuration(tl);
  if (snap?.state === "RACING") {
    const elapsedSec = (performance.now() - raceStartMs) / 1000;
    // Fall back to 1:1 playback if the server didn't advertise a window.
    const raceSec = snap.race_ms ? snap.race_ms / 1000 : duration;
    // Vlad msg 2272: pace playback by the speed-compressing warp so the camera-
    // subject never zooms past ~VMAX and lulls don't drag, while keeping the
    // mid-range variation. The warp is a bijection [0,raceSec]→[0,duration] so
    // it lands the finish at SETTLED exactly like 1:1. Falls back to the legacy
    // accelerated/scaled mapping when no warp was built (degenerate timeline).
    if (warp) return warp.virtualAt(elapsedSec);
    return acceleratedVirtualTime(elapsedSec, raceSec, duration, boostAt, FINISH_BOOST_FACTOR);
  }
  return duration;
}

function fractionsFor(
  snap: Snapshot | null,
  raceStartMs: number,
  boostAt: number | null,
  warp: PlaybackWarp | null,
): { fracs: number[]; winner: number } {
  if (!snap || snap.descriptor.marble_count === 0) return { fracs: [], winner: 0 };
  const count = snap.descriptor.marble_count;
  const winner = snap.outcome?.finish?.[0] ?? 0;
  const tl = snap.outcome?.timeline ?? [];

  if (tl.length === 0) return { fracs: new Array(count).fill(0), winner };

  return { fracs: normalizedFrameAt(tl, virtualTimeFor(snap, raceStartMs, boostAt, warp)), winner };
}

// has3D reports whether the revealed timeline carries the 3D `points` channel,
// which selects the Race3D renderer over the 2D lane canvas.
function has3D(snap: Snapshot | null): boolean {
  const tl = snap?.outcome?.timeline;
  return !!tl && tl.length > 0 && Array.isArray(tl[0].points) && tl[0].points.length > 0;
}

export function RoundView() {
  const snapshot = useRoundStore((s) => s.snapshot);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snapRef = useRef<Snapshot | null>(snapshot);
  const raceStartRef = useRef(0);
  // Leader-finish virtual time for the current round, used by the post-leader
  // playback boost (SP9 #61). Memoized on round_id because the revealed timeline
  // is delivered atomically by the server and doesn't change mid-round. null
  // means "no boost" — acceleratedVirtualTime then falls back to plain scaling.
  const boostAtRef = useRef<number | null>(null);
  const lastBoostRoundIdRef = useRef<string | null>(null);
  // Speed-pacing warp for the current round (Vlad msg 2272), memoized on
  // round_id like boostAt — the revealed timeline is atomic per round.
  const warpRef = useRef<PlaybackWarp | null>(null);

  // Once the 3D renderer reports an async failure (course fetch / WebGL ctor),
  // drop to the 2D lane view for the rest of the session.
  const [render3DFailed, setRender3DFailed] = useState(false);
  const handle3DError = useCallback(() => setRender3DFailed(true), []);

  snapRef.current = snapshot;

  // Compute leader-finish virtual time once per round, the first time we see a
  // populated timeline for that round_id. The scan is O(frames × marbles) so it
  // would be wasteful to redo per RAF tick (60 Hz × ~100 frames × ~10 marbles).
  const currentRoundId = snapshot?.round_id ?? null;
  const currentTimeline = snapshot?.outcome?.timeline;
  if (
    currentRoundId !== lastBoostRoundIdRef.current &&
    currentTimeline &&
    currentTimeline.length > 0
  ) {
    boostAtRef.current = leaderFinishVirtualTime(currentTimeline);
    // Build the speed-pacing warp from the same atomic timeline (Vlad msg 2272).
    // race_ms carries the SP9 #115 racing-dwell override once RACING is entered,
    // so the warp's bijection lands the finish at SETTLED exactly.
    const raceSec = snapshot?.race_ms ? snapshot.race_ms / 1000 : timelineDuration(currentTimeline);
    warpRef.current = buildPlaybackWarp(currentTimeline, raceSec);
    lastBoostRoundIdRef.current = currentRoundId;
  } else if (currentRoundId === null) {
    boostAtRef.current = null;
    warpRef.current = null;
    lastBoostRoundIdRef.current = null;
  }

  // Anchor the wall-clock start of the RACING phase to the SERVER's clock, not
  // the moment this client first saw RACING. Each RACING snapshot carries
  // race_elapsed_ms (how long the server has been racing); we set
  //   raceStart = now - elapsed
  // so playback resumes at the server's true position. Without this, a client
  // that loaded mid-race replayed from the top of the course and snapped to the
  // finish after a few seconds — the "race feels like ~10s" bug. Re-anchoring on
  // every RACING snapshot also corrects any drift; the first snapshot of a new
  // round (elapsed≈0) starts it from the top as expected.
  useEffect(() => {
    if (snapshot?.state === "RACING") {
      raceStartRef.current = raceStartFromElapsed(performance.now(), snapshot.race_elapsed_ms ?? 0);
    }
  }, [snapshot?.state, snapshot?.round_id, snapshot?.race_elapsed_ms]);

// Continuous draw loop (2D lane view). No-ops while the 3D renderer owns the
  // view, since the canvas is unmounted and canvasRef.current is null.
  useEffect(() => {
    let raf = 0;
    const render = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        const { fracs, winner } = fractionsFor(
          snapRef.current,
          raceStartRef.current,
          boostAtRef.current,
          warpRef.current,
        );
        drawRace(ctx, canvas.width, canvas.height, fracs, winner);
      }
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Shared timing source for the 3D renderer's own animation loop.
  const getVirtualTime = useCallback(
    () => virtualTimeFor(snapRef.current, raceStartRef.current, boostAtRef.current, warpRef.current),
    [],
  );

  const state = snapshot?.state ?? "IDLE";
  const winnerId = snapshot?.outcome?.finish?.[0];
  // SP9 #80.6 Phase A: mount Race3D for ANY 3D-track snapshot in a valid
  // state, including the pre-race window. has3D() looks at the revealed
  // timeline (`points` channel) — that doesn't exist before RACING, so we
  // OR it with a descriptor-level check on track_id so the unified canvas
  // can come up as soon as a round is scheduled. Legacy oval@v1 still
  // falls through to canvas2D since its descriptor reports track_id="oval".
  // PRE_RACE + RACING + SETTLED + ARCHIVED are all valid 3D-render states;
  // IDLE/VOID get the 2D canvas (snapshot is null or has no descriptor of
  // interest). webglAvailable() and render3DFailed gate as before.
  const isVerticalTrack = snapshot?.descriptor.track_id === VERTICAL_TRACK;
  const has3DRender =
    !!snapshot &&
    (has3D(snapshot) || (isVerticalTrack && (PRE_RACE_STATES.has(state) || state === "RACING" || state === "SETTLED" || state === "ARCHIVED"))) &&
    webglAvailable() &&
    !render3DFailed;

  // The 2D lane canvas — also the fallback whenever 3D is unavailable or crashes.
  // The continuous draw loop above no-ops until this canvas is actually mounted.
  const canvas2D = <canvas ref={canvasRef} width={720} height={320} className="race-canvas" />;

  return (
    <section className="round-view">
      <div className={`state-banner state-${state}`}>
        <span className="state-label">{STATE_LABELS[state] ?? state}</span>
        {snapshot?.round_id && <span className="round-id">{snapshot.round_id}</span>}
        {winnerId && (state === "SETTLED" || state === "ARCHIVED") && (
          <span className="winner">🏆 marble_{winnerId}</span>
        )}
      </div>
      {has3DRender && snapshot ? (
        <div className="race-3d-wrap">
          <Standings
            timeline={snapshot.outcome?.timeline ?? []}
            marbleCount={snapshot.descriptor.marble_count}
            winner={winnerId ?? 0}
            getVirtualTime={getVirtualTime}
            finishOrder={snapshot.outcome?.finish}
          />
          <RaceErrorBoundary fallback={canvas2D}>
            <Suspense fallback={<div className="race-3d" />}>
              <Race3D
                roundId={snapshot.round_id}
                descriptor={snapshot.descriptor}
                timeline={snapshot.outcome?.timeline ?? []}
                winner={winnerId ?? 0}
                finishOrder={snapshot.outcome?.finish}
                getVirtualTime={getVirtualTime}
                state={state}
                raceStartsInMs={snapshot.race_starts_in_ms}
                roundEndsInMs={snapshot.round_ends_in_ms}
                onError={handle3DError}
              />
            </Suspense>
          </RaceErrorBoundary>
        </div>
      ) : (
        canvas2D
      )}
      {snapshot?.commit && (
        // SP9 #104 (Vlad msg 1262 — «пиши номер commit полностью без
        // обрезания»): the live commit/seed banner used to show the first
        // 16 chars + ellipsis; mirror the History fix and render the full
        // 64-char hex, click-to-copy. The title attribute reads the same
        // hash so a hover screenshot is enough to read it on a desktop.
        // word-break + monospace styling lives in `.fairness span` so the
        // long string wraps cleanly inside the bottom strip.
        <div className="fairness">
          <span
            className="fair-hex"
            title={`Click to copy commit\n${snapshot.commit}`}
            role="button"
            onClick={() => {
              navigator.clipboard?.writeText(snapshot.commit);
            }}
          >
            commit {snapshot.commit}
          </span>
          {snapshot.seed && (
            <span
              className="fair-hex"
              title={`Click to copy seed\n${snapshot.seed}`}
              role="button"
              onClick={() => {
                navigator.clipboard?.writeText(snapshot.seed!);
              }}
            >
              seed {snapshot.seed}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
