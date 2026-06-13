import { useMemo } from "react";
import type { PricedSelection } from "../api/types";
import { lockedMarkets, useBettingStore } from "../store/bettingStore";
import { useRoundStore } from "../store/roundStore";
import { selectionKey } from "../store/betting";
import { marbleColor } from "../race/marbleColor";
import { flagSwatch } from "../race/flagTexture";

const MARKET_TITLES: Record<string, string> = {
  WINNER: "Winner",
  TOP_3: "Top 3 finish",
  WINNER_ODD_EVEN: "Winner odd / even",
  CHECKPOINT_LEADER: "Leader at halfway",
};

// MARKET_SUBTITLES adds a one-line hint under markets that need it (e.g.
// in-running markets resolve mid-race, not at the finish).
const MARKET_SUBTITLES: Record<string, string> = {
  CHECKPOINT_LEADER: "In-running · settles as the race passes the halfway checkpoint",
};

// marbleNumber returns the 1-based id from "marble_N" outcome strings, or null
// for non-marble outcomes (ODD/EVEN, etc.) so the chip can fall back to the
// outcome label.
function marbleNumber(outcome: string): number | null {
  const parts = outcome.split("_");
  if (parts.length !== 2 || parts[0] !== "marble") return null;
  const n = Number(parts[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function MarketsPanel() {
  const snapshot = useRoundStore((s) => s.snapshot);
  const legs = useBettingStore((s) => s.legs);
  const add = useBettingStore((s) => s.add);
  const remove = useBettingStore((s) => s.remove);
  const placedMarkets = useBettingStore((s) => s.placedMarkets);
  const placedRoundId = useBettingStore((s) => s.placedRoundId);

  const open = snapshot?.state === "BETTING_OPEN";
  const board = snapshot?.board ?? [];
  const total = snapshot?.descriptor.marble_count ?? board.length;
  const pinned = new Set(legs.map((l) => selectionKey(l.selection)));
  // msg 1706: any market the bettor has placed in (for this round) is
  // locked — the remaining selections in that market render disabled.
  const placedLock = (() => {
    void placedMarkets; void placedRoundId; // subscribe so the panel re-renders on change
    return lockedMarkets(snapshot?.round_id ?? null);
  })();
  // msg 1765: a market that already has a leg in the slip locks its OTHER
  // selections immediately (the user can still unpick the pinned one to
  // change their mind, but cannot stack mutually exclusive bets in the same
  // market — that would let the bettor cover both sides of a market).
  const slipMarkets = new Set(legs.map((l) => l.selection.market));

  // Mini-flag swatches per marble id, built once per race (same source +
  // styling as <Standings>), so the bet chip's marble identifier matches the
  // race-panel chip 1:1 — Vlad msg 1098 wants the bet selector to read as
  // "<id>(<flag>)" with the same flag art as the race header.
  const swatches = useMemo(() => {
    const m = new Map<number, string>();
    for (let id = 1; id <= total; id++) m.set(id, flagSwatch(id));
    return m;
  }, [total]);

  // Group board rows by market, preserving the server's catalog order.
  const groups: { market: string; rows: PricedSelection[] }[] = [];
  for (const row of board) {
    let g = groups.find((x) => x.market === row.market);
    if (!g) {
      g = { market: row.market, rows: [] };
      groups.push(g);
    }
    g.rows.push(row);
  }

  return (
    <section className="markets">
      {!open && <p className="markets-hint">Betting opens at the start of the next round.</p>}
      {groups.map((g) => {
        const isPlaced = placedLock.has(g.market);
        const hasSlipLeg = slipMarkets.has(g.market);
        const marketLocked = isPlaced || hasSlipLeg;
        return (
          <div key={g.market} className={`market${marketLocked ? " locked" : ""}`}>
            <h3>{MARKET_TITLES[g.market] ?? g.market}</h3>
            {MARKET_SUBTITLES[g.market] && <p className="market-sub">{MARKET_SUBTITLES[g.market]}</p>}
            {isPlaced && <p className="market-sub market-locked-hint">Bet already placed on this market.</p>}
            {!isPlaced && hasSlipLeg && (
              <p className="market-sub market-locked-hint">
                One selection from this market is already in your slip — uncheck it to switch.
              </p>
            )}
            <div className="selection-grid">
              {g.rows.map((row) => {
                const isPinned = pinned.has(selectionKey({ market: row.market, outcome: row.outcome }));
                const id = marbleNumber(row.outcome);
                const swatch = id !== null ? swatches.get(id) ?? "" : "";
                const flagStyle = swatch
                  ? { backgroundImage: `url(${swatch})` }
                  : id !== null
                    ? { background: marbleColor(id, total) }
                    : undefined;
                // msg 1765: the slip lock disables only the OTHER selections in
                // the market — the pinned one stays clickable so it can be
                // unpicked. The placed lock (msg 1706) disables everything.
                const lockedBySlip = hasSlipLeg && !isPinned;
                const disabled = !open || isPlaced || lockedBySlip;
                return (
                  <button
                    key={row.outcome}
                    className={`selection${isPinned ? " pinned" : ""}${(isPlaced || lockedBySlip) ? " locked" : ""}`}
                    disabled={disabled}
                    onClick={() => (isPinned ? remove({ market: row.market, outcome: row.outcome }) : add(row))}
                    title={
                      isPlaced
                        ? `Bet already placed in ${MARKET_TITLES[row.market] ?? row.market}`
                        : lockedBySlip
                          ? `Already picked another selection in ${MARKET_TITLES[row.market] ?? row.market}`
                          : isPinned
                            ? `Click to unpick`
                            : `${row.market} · ${row.outcome}`
                    }
                  >
                    {id !== null ? (
                      <>
                        <span className="sel-id">{id}</span>
                        <span className="sel-flag" style={flagStyle} aria-hidden="true" />
                      </>
                    ) : (
                      <span className="sel-name">{row.outcome}</span>
                    )}
                    <span className="sel-odds">{row.decimal}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}
