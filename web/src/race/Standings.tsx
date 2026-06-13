// Standings is the live race order shown as a gray panel over the top of the 3D
// scene: who is in which position at each moment. It reads the same revealed
// timeline the renderer plays (frame.positions = 1D descent distance, larger =
// further down the course = leading) via frameAt, ranks the marbles, and renders
// rank chips. It computes outcomes from nothing — purely a presentation overlay
// of the already-revealed timeline — so the fairness guarantee is untouched.
//
// It runs its own rAF (the renderer owns the WebGL loop; this only touches the
// DOM) and re-renders React state only when the ORDER changes, not every frame,
// so the overlay is effectively free.

import { useEffect, useMemo, useRef, useState } from "react";
import type { Frame } from "../api/types";
import { marbleColor } from "./marbleColor";
import { flagSwatch } from "./flagTexture";
import { standingsOrder } from "./playback";

// PODIUM_CLASS maps the top-three rank index (0,1,2) to its medal class so the
// leading trio is highlighted gold / silver / bronze. Ranks 3+ get no medal.
const PODIUM_CLASS = ["podium-gold", "podium-silver", "podium-bronze"];

interface StandingsProps {
  timeline: Frame[];
  marbleCount: number;
  winner: number; // 1-based id, 0 if undecided
  getVirtualTime: () => number;
  finishOrder?: number[]; // authoritative finish order from Outcome.Finish (1-based ids, winner first)
}

export function Standings({ timeline, marbleCount, getVirtualTime, finishOrder }: StandingsProps) {
  // The order blends live descent position with the authoritative finish order
  // (see playback.standingsOrder): still-racing marbles rank by where they are on
  // screen, finished marbles by their gate-crossing order. This tracks the balls
  // throughout the descent and converges smoothly to the final podium, instead of
  // snapping to the finish sequence the moment the outcome is revealed.
  const [order, setOrder] = useState<number[]>(() =>
    standingsOrder(timeline, marbleCount, getVirtualTime(), finishOrder)
  );
  const orderRef = useRef(order);
  orderRef.current = order;

  // Mini-flag swatches, one per marble id, built once: the panel chip shows the
  // SAME flag as the 3D ball on the field (matching colours, per Vlad's note).
  const swatches = useMemo(() => {
    const m = new Map<number, string>();
    for (let id = 1; id <= marbleCount; id++) m.set(id, flagSwatch(id));
    return m;
  }, [marbleCount]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const next = standingsOrder(timeline, marbleCount, getVirtualTime(), finishOrder);
      const prev = orderRef.current;
      // Only re-render when the order actually changed.
      let changed = next.length !== prev.length;
      for (let i = 0; !changed && i < next.length; i++) changed = next[i] !== prev[i];
      if (changed) setOrder(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [timeline, marbleCount, getVirtualTime, finishOrder]);

  // Chips are laid out leader-first, but the panel reads RIGHT-TO-LEFT (CSS
  // row-reverse): 1st place sits on the right, 8th on the left (per Vlad). The
  // rank number on each chip is its finishing/standing position (1 = leader).
  return (
    <div className="standings" aria-label="race standings">
      {order.map((id, rank) => {
        const swatch = swatches.get(id) ?? "";
        const podium = rank < PODIUM_CLASS.length ? ` ${PODIUM_CLASS[rank]}` : "";
        return (
          <span key={id} className={`standings-chip${podium}`}>
            <span className="standings-rank">{rank + 1}</span>
            <span
              className="standings-flag"
              style={
                swatch
                  ? { backgroundImage: `url(${swatch})` }
                  : { background: marbleColor(id, marbleCount) }
              }
            />
            <span className="standings-id">{id}</span>
          </span>
        );
      })}
    </div>
  );
}
