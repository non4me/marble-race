import { useEffect, useMemo, useRef } from "react";
import type { Bet, RoundState, Selection } from "../api/types";
import { useBettingStore } from "../store/bettingStore";
import { useRoundStore } from "../store/roundStore";
import { useWalletStore } from "../store/walletStore";
import { comboOdds, potentialPayout } from "../store/betting";
import { formatMoney, formatOdds } from "../format";
import { flagSwatch } from "../race/flagTexture";
import { marbleColor } from "../race/marbleColor";

// SP9 #70 (Vlad msg 1145) — Bet slip now surfaces placed bets for the active
// round and switches to read-only when the round leaves BETTING_OPEN.
// SP9 #74 (Vlad msg 1158 — «Bet slip история ставок не нужна только активная»)
// — only ACCEPTED (still in play) bets are shown; once a bet settles to WON,
// LOST, or VOID it falls out of the slip. Round-flip auto-clear handles stale
// construction state from a prior round.
// SP9 #75 (Vlad msg 1159 — red underline under «WINNER·marble_1») — placed-bet
// selections render as a friendly market label + flag swatch + #id chip,
// matching the Standings / Markets chip vocabulary, instead of raw
// "MARKET·outcome" strings.

const STATE_HINT: Partial<Record<RoundState, string>> = {
  IDLE: "Waiting for next round…",
  SCHEDULED: "Round opening soon…",
  BETTING_CLOSED: "Closed. Race about to start…",
  RACING: "Race in progress — bets locked.",
  SETTLED: "Round settled.",
  VOID: "Round voided.",
  ARCHIVED: "Round archived.",
};

const STATUS_LABEL: Record<Bet["status"], string> = {
  ACCEPTED: "Open",
  WON: "Won",
  LOST: "Lost",
  VOID: "Void",
};

const MARKET_LABEL: Record<string, string> = {
  WINNER: "Winner",
  TOP_3: "Top 3",
  WINNER_ODD_EVEN: "Odd / Even",
  CHECKPOINT_LEADER: "Halfway",
};

// marbleNumber pulls the 1-based id out of an outcome like "marble_3".
// Returns null for non-marble outcomes (ODD, EVEN, …) so the chip falls back
// to a plain text label.
function marbleNumber(outcome: string): number | null {
  const parts = outcome.split("_");
  if (parts.length !== 2 || parts[0] !== "marble") return null;
  const n = Number(parts[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// SelectionChip renders one leg of a placed bet: friendly market label, then
// a marble identity (flag swatch + #id) for marble-based outcomes or the
// outcome label itself for ODD/EVEN-style markets.
function SelectionChip({
  selection,
  swatches,
  total,
}: {
  selection: Selection;
  swatches: Map<number, string>;
  total: number;
}) {
  const market = MARKET_LABEL[selection.market] ?? selection.market;
  const id = marbleNumber(selection.outcome);
  if (id === null) {
    return (
      <span className="sel-chip">
        <span className="sel-chip-market">{market}</span>
        <span className="sel-chip-outcome">{selection.outcome}</span>
      </span>
    );
  }
  const swatch = swatches.get(id) ?? "";
  const flagStyle = swatch
    ? { backgroundImage: `url(${swatch})` }
    : { background: marbleColor(id, total || 8) };
  return (
    <span className="sel-chip">
      <span className="sel-chip-market">{market}</span>
      <span className="sel-chip-flag" style={flagStyle} aria-hidden="true" />
      <span className="sel-chip-id">#{id}</span>
    </span>
  );
}

export function BetSlip() {
  const { legs, stake, status, message, pendingChanges, remove, setStake, clear, submit } = useBettingStore();
  const snapshot = useRoundStore((s) => s.snapshot);
  const history = useWalletStore((s) => s.history);

  const roundId = snapshot?.round_id ?? null;
  const state = snapshot?.state ?? "IDLE";
  const isOpen = state === "BETTING_OPEN";
  const total = snapshot?.descriptor.marble_count ?? 0;

  // SP9 #74: only ACCEPTED (in play) bets in the slip. WON/LOST/VOID are
  // history, not active stakes — they belong on a results screen, not here.
  // Newest-first by accepted_at (ISO string, so lexical sort is chronological).
  const placedBets = roundId
    ? history
        .filter((b) => b.round_id === roundId && b.status === "ACCEPTED")
        .slice()
        .sort((a, b) => (a.accepted_at < b.accepted_at ? 1 : -1))
    : [];

  // Flag swatch cache for the selection chips. Built once per marble count
  // and shared across every placed-bet card on the screen.
  const swatches = useMemo(() => {
    const m = new Map<number, string>();
    for (let id = 1; id <= total; id++) m.set(id, flagSwatch(id));
    return m;
  }, [total]);

  // Drop stale construction state when the round flips. Skip the first render
  // (prevRound is null) so we don't clear a slip the user is mid-building
  // when they first land on the page.
  const prevRound = useRef<string | null>(null);
  useEffect(() => {
    if (prevRound.current !== null && prevRound.current !== roundId) {
      if (useBettingStore.getState().legs.length > 0) useBettingStore.getState().clear();
    }
    prevRound.current = roundId;
  }, [roundId]);

  const combo = comboOdds(legs);
  const payout = potentialPayout(legs, stake);
  const reconfirm = status === "odds_changed";
  const submitting = status === "submitting";

  return (
    <section className="betslip">
      <div className="betslip-head">
        <h3>Bet slip</h3>
        {isOpen && legs.length > 0 && (
          <button className="link" onClick={clear}>
            clear
          </button>
        )}
      </div>

      {placedBets.length > 0 && (
        <div className="placed-bets">
          <div className="placed-bets-title">Your bets · this round</div>
          <ul className="placed-bet-list">
            {placedBets.map((bet) => {
              const potential = Math.floor((bet.stake * bet.accepted_odds) / 100);
              return (
                <li key={bet.id} className={`placed-bet status-${bet.status.toLowerCase()}`}>
                  <div className="placed-bet-head">
                    <span className="placed-bet-stake">
                      {formatMoney(bet.stake)} @ {formatOdds(bet.accepted_odds)}
                    </span>
                    <span className={`placed-bet-status status-${bet.status.toLowerCase()}`}>
                      {STATUS_LABEL[bet.status]}
                    </span>
                  </div>
                  <div className="placed-bet-selections">
                    {bet.selections.map((s, idx) => (
                      <span key={`${s.market}:${s.outcome}`}>
                        {idx > 0 && <span className="sel-chip-sep">+</span>}
                        <SelectionChip selection={s} swatches={swatches} total={total} />
                      </span>
                    ))}
                  </div>
                  <div className="placed-bet-result">
                    <span className="result-potential">Potential {formatMoney(potential)}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!isOpen && (
        <p className="betslip-hint">{STATE_HINT[state] ?? "Bets are locked."}</p>
      )}

      {isOpen && (
        <>
          {legs.length === 0 ? (
            <p className="betslip-empty">
              {placedBets.length > 0
                ? "Tap odds to add another bet."
                : "Tap odds to add a selection. Multiple legs become a combo."}
            </p>
          ) : (
            <>
              <ul className="legs">
                {legs.map((leg) => {
                  const change = pendingChanges.find(
                    (c) => c.selection.market === leg.selection.market && c.selection.outcome === leg.selection.outcome,
                  );
                  return (
                    <li
                      key={`${leg.selection.market}:${leg.selection.outcome}`}
                      className={change ? "leg changed" : "leg"}
                    >
                      <span className="leg-market">{leg.selection.market}</span>
                      <span className="leg-outcome">{leg.selection.outcome}</span>
                      <span className="leg-odds">
                        {change && change.oldOdds !== change.newOdds && (
                          <span className="old-odds">{formatOdds(change.oldOdds)}</span>
                        )}
                        {formatOdds(leg.displayed_odds)}
                      </span>
                      <button className="leg-x" onClick={() => remove(leg.selection)} aria-label="remove">
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>

              <label className="stake-row">
                <span>Stake (PLN)</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={stake / 100}
                  onChange={(e) => setStake(Math.round(Number(e.target.value) * 100))}
                />
              </label>

              <div className="slip-summary">
                <div>
                  <span>Combo odds</span>
                  <strong>{formatOdds(combo)}</strong>
                </div>
                <div>
                  <span>Potential payout</span>
                  <strong>{formatMoney(payout)}</strong>
                </div>
              </div>

              {message && <p className={`slip-msg ${status}`}>{message}</p>}

              <button
                className={`submit${reconfirm ? " reconfirm" : ""}`}
                disabled={submitting}
                onClick={() => void submit()}
              >
                {submitting ? "Placing…" : reconfirm ? "Confirm at new odds" : "Place bet"}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
