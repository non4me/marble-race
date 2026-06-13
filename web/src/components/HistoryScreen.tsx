import { useMemo } from "react";
import { useRoundStore } from "../store/roundStore";
import { useWalletStore } from "../store/walletStore";
import { flagSwatch } from "../race/flagTexture";
import { marbleColor } from "../race/marbleColor";
import { formatMoney, formatOdds } from "../format";
import type { Bet } from "../api/types";

// HistoryScreen renders the last few race results.
//
// SP9 #69 (Vlad msg 1144) — switched data source from walletStore.history
// (bettor's bets) to snapshot.recent_results (race outcomes ring buffer).
// SP9 #73 (Vlad msg 1157 — «в History показывай полный результат то что в
// панеле забега»): expanded the row from a top-3 podium to the full finish
// order, rendered with the same flag-swatch + rank-number chip style as the
// in-race Standings overlay. Same visual vocabulary on the live race header
// and the history row makes the rounds read continuously.
//
// SP9 #77 (Vlad msg 1162) — chips are laid out with rank 1 RIGHTMOST,
// mirroring the in-race .standings overlay (row-reverse). Vlad wanted the
// History row to read with the same winner-on-the-right vocabulary as the
// live panel so the two surfaces speak the same visual language. The CSS
// rule lives in .result-standings (flex-direction: row-reverse).
//
// SP9 #79 (Vlad msg 1167 — «в History нужно добавить историю выигршей/
// проигрышей как допинформацию к забегам для которых они были сделаны. И
// время начала добавь в инфорамацию»): each row now carries
//   (a) a START-TIME chip with the server's racingStartedAt (HH:MM:SS, local
//       timezone — formatted client-side from the RFC3339 string), and
//   (b) a "Your bets" strip listing every bet THIS bettor had on that round,
//       cross-referenced from walletStore.history by round_id. Each bet
//       shows status (Won/Lost/Open/Void), selection chip, stake @ odds,
//       and on a resolved bet the net P/L (+payout-stake on WON, −stake on
//       LOST). No bets → no strip, so non-bettors still get a clean feed.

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
// Mirrors BetSlip — duplicated here to keep History self-contained; the
// helper is three lines, factoring it out costs more clarity than it saves.
function marbleNumber(outcome: string): number | null {
  const parts = outcome.split("_");
  if (parts.length !== 2 || parts[0] !== "marble") return null;
  const n = Number(parts[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// formatStart renders the RFC3339 start instant as HH:MM:SS in the user's
// local timezone. Empty string when the field is absent (older entries in
// the ring) so the caller can suppress the chip cleanly.
function formatStart(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

// signedMoney shows the net delta for a resolved bet: +payout-stake on WON,
// −stake on LOST, ±0 otherwise. WON's `payout` already includes the stake
// returned, so net = payout − stake. VOID returns the stake → net 0.
function signedMoney(bet: Bet): string {
  if (bet.status === "WON") {
    const net = bet.payout - bet.stake;
    return (net >= 0 ? "+" : "−") + formatMoney(Math.abs(net));
  }
  if (bet.status === "LOST") return "−" + formatMoney(bet.stake);
  return "";
}

function BetChip({
  bet,
  swatches,
  total,
}: {
  bet: Bet;
  swatches: Map<number, string>;
  total: number;
}) {
  // A bet can be a combo (multiple legs); show the FIRST leg compactly with
  // a "+N" tag if there are more. Keeps the row scannable; the full slip
  // for the current round is on the live Bet slip, so History prioritises
  // outcome over leg detail.
  const first = bet.selections[0];
  const extra = bet.selections.length > 1 ? `+${bet.selections.length - 1}` : "";
  const market = first ? MARKET_LABEL[first.market] ?? first.market : "—";
  const id = first ? marbleNumber(first.outcome) : null;
  const swatch = id !== null ? swatches.get(id) ?? "" : "";
  const flagStyle =
    id !== null
      ? swatch
        ? { backgroundImage: `url(${swatch})` }
        : { background: marbleColor(id, total || 8) }
      : null;
  const net = signedMoney(bet);
  return (
    <span className={`bethist-chip status-${bet.status.toLowerCase()}`}>
      <span className={`bethist-badge status-${bet.status.toLowerCase()}`}>{STATUS_LABEL[bet.status]}</span>
      <span className="sel-chip">
        <span className="sel-chip-market">{market}</span>
        {id !== null && flagStyle ? (
          <>
            <span className="sel-chip-flag" style={flagStyle} aria-hidden="true" />
            <span className="sel-chip-id">#{id}</span>
          </>
        ) : (
          first && <span className="sel-chip-outcome">{first.outcome}</span>
        )}
        {extra && <span className="sel-chip-id">{extra}</span>}
      </span>
      <span className="bethist-stake">
        {formatMoney(bet.stake)} @ {formatOdds(bet.accepted_odds)}
      </span>
      {net && <span className={`bethist-net status-${bet.status.toLowerCase()}`}>{net}</span>}
    </span>
  );
}

export function HistoryScreen() {
  const snapshot = useRoundStore((s) => s.snapshot);
  const history = useWalletStore((s) => s.history);
  const results = snapshot?.recent_results ?? [];
  const total = snapshot?.descriptor.marble_count ?? 0;

  // Precompute one swatch per marble id; cheap, but worth caching across
  // result rows (the same 8 swatches repeat for every row).
  const swatches = useMemo(() => {
    const m = new Map<number, string>();
    for (let id = 1; id <= total; id++) m.set(id, flagSwatch(id));
    return m;
  }, [total]);

  // Index bets by round_id once per render. Newest accepted first per round
  // so the most recently placed bet leads the strip. ISO strings sort
  // lexically the same as chronologically.
  const betsByRound = useMemo(() => {
    const idx = new Map<string, Bet[]>();
    for (const b of history) {
      const arr = idx.get(b.round_id);
      if (arr) arr.push(b);
      else idx.set(b.round_id, [b]);
    }
    for (const arr of idx.values()) {
      arr.sort((a, b) => (a.accepted_at < b.accepted_at ? 1 : -1));
    }
    return idx;
  }, [history]);

  return (
    <section className="history">
      <h3>History</h3>
      {results.length === 0 ? (
        <p className="history-empty">No finished races yet.</p>
      ) : (
        <ul className="result-list">
          {results.map((r) => {
            const startedAt = formatStart(r.started_at);
            const bets = betsByRound.get(r.round_id) ?? [];
            return (
              <li key={r.round_id} className="result-row">
                {/* SP9 #105 (Vlad msg 1269, with sketch): two-tier card —
                    the commit hex is the title strip on top, race time +
                    finish order live in a slightly-lighter inset below.
                    Replaces the SP9 #97.1 left-right (id-block | standings)
                    head; Vlad's sketch separates "what round" (commit) from
                    "what happened" (time + order) so the eye can scan the
                    column by either axis without the two competing for the
                    same row. */}
                <div className="result-commit-row">
                  {/* SP9 #97.1: round label = first 12 chars of commit. SP9
                      #104 (Vlad msg 1262 — «пиши номер commit полностью без
                      обрезания»): show the FULL 64-char commit hex when the
                      server surfaces it, falling back to the 12-char
                      round_id prefix for older ring entries. Monospace and
                      click-to-copy so a screenshot like Vlad's
                      "ef93b13e59732456…" can be unambiguously identified. */}
                  <span
                    className="result-round"
                    title={r.commit ? `Click to copy commit\n${r.commit}` : "Round commit prefix"}
                    role={r.commit ? "button" : undefined}
                    onClick={
                      r.commit
                        ? () => {
                            navigator.clipboard?.writeText(r.commit!);
                          }
                        : undefined
                    }
                  >
                    {r.commit ?? r.round_id}
                  </span>
                </div>
                <div className="result-body">
                  {startedAt && (
                    <span className="result-time" title="Race start">{startedAt}</span>
                  )}
                  <span className="result-standings">
                    {r.finish.map((id, rank) => {
                      const swatch = swatches.get(id) ?? "";
                      const podium =
                        rank === 0
                          ? " podium-gold"
                          : rank === 1
                            ? " podium-silver"
                            : rank === 2
                              ? " podium-bronze"
                              : "";
                      return (
                        <span key={`${id}-${rank}`} className={`standings-chip${podium}`}>
                          <span className="standings-rank">{rank + 1}</span>
                          <span
                            className="standings-flag"
                            style={
                              swatch
                                ? { backgroundImage: `url(${swatch})` }
                                : { background: marbleColor(id, total || 8) }
                            }
                          />
                          <span className="standings-id">{id}</span>
                        </span>
                      );
                    })}
                  </span>
                </div>
                {bets.length > 0 && (
                  <div className="result-bets" aria-label="Your bets on this round">
                    {bets.map((b) => (
                      <BetChip key={b.id} bet={b} swatches={swatches} total={total} />
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
