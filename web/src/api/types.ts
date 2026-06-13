// Typed mirrors of the Go JSON shapes served by the marbled API. Field names
// match the `json:` tags exactly so responses deserialize without remapping.

export type Money = number; // minor units (e.g. grosze)
export type OddsValue = number; // hundredths: 650 == 6.50

export type RoundState =
  | "IDLE"
  | "SCHEDULED"
  | "BETTING_OPEN"
  | "BETTING_CLOSED"
  | "RACING"
  | "SETTLED"
  | "VOID"
  | "ARCHIVED";

export type BetStatus = "ACCEPTED" | "WON" | "LOST" | "VOID";

export interface Selection {
  market: string;
  outcome: string;
}

export interface PricedSelection {
  market: string;
  outcome: string;
  odds: OddsValue;
  decimal: string; // "6.50"
}

export interface RaceDescriptor {
  track_id: string;
  track_version: string;
  marble_count: number;
  forms: number[]; // index 0 == marble 1
}

// NodeState is one dynamic node's renderable transform at a frame (mirrors
// sim.NodeState). Fields are interpreted per kind: mine — a is the centre, scale
// the current radius, active whether it is blasting; barrier — a base, b top,
// scale half-width, active whether it is up; platform — a the top-surface centre,
// b the slide axis, scale half-width; seesaw — a the hinge, b the (bending) free
// end, scale half-width. Cosmetic (excluded from the fairness check).
export interface NodeState {
  kind: string;
  a: [number, number, number];
  b: [number, number, number];
  scale: number;
  active: boolean;
}

export interface Frame {
  t: number; // virtual seconds
  positions: number[]; // [0,1] progress, index 0 == marble 1 (game-logic channel)
  points?: number[][]; // 3D world position [x,y,z] per marble (renderer, 3D sim only)
  nodes?: NodeState[]; // dynamic-node render states (renderer, courses with dynamics only)
}

// RaceEvent is a non-authoritative render cue (sparks, screen-shake, slow-mo)
// emitted by the 3D sim. Excluded from the fairness check.
export interface RaceEvent {
  t: number;
  kind: string;
  marble: number;
}

export interface Outcome {
  finish: number[]; // marble ids, winner first
  checkpoints: number[][];
  timeline: Frame[];
  events?: RaceEvent[]; // 3D render cues (cosmetic)
}

// One past-round entry surfaced via Snapshot.recent_results. The finish array
// is the full podium (winner first); HistoryScreen renders the first three.
// Added for SP9 #69 (Vlad msg 1144 — History panel switched from bet feed to
// race-results feed).
//
// SP9 #79 (Vlad msg 1167 — «время начала добавь в инфорамацию»): started_at is
// the server's RFC3339 timestamp of when the round entered RACING. Optional
// because old snapshots in the ring (pre-upgrade) won't carry it; the client
// renders "—" when absent.
// SP9 #104 (Vlad msg 1262 — «пиши номер commit полностью без обрезания»):
// commit is the full 64-char SHA-256 round commit; the History chip uses it
// instead of round_id (which is the 12-char prefix per SP9 #97.1) so the
// hex is unambiguous and copy-paste round-trips. Optional because older
// snapshots in the ring (pre-upgrade) won't carry it; client falls back to
// round_id when absent.
export interface RecentResult {
  round_id: string;
  commit?: string;
  finish: number[];
  started_at?: string;
}

export interface Snapshot {
  round_id: string;
  state: RoundState;
  commit: string;
  descriptor: RaceDescriptor;
  board: PricedSelection[];
  outcome?: Outcome; // revealed from RACING onward
  seed?: string; // revealed once SETTLED
  race_ms: number; // wall-clock length of the RACING phase; playback scales by this
  race_elapsed_ms?: number; // server's elapsed RACING time; client anchors playback to it
  race_starts_in_ms?: number; // authoritative ms until RACING begins; drives the pre-race countdown (0 from RACING on)
  round_ends_in_ms?: number; // authoritative ms until the podium display ends (next round replaces the scene); drives the finale dissipation burst (0 outside SETTLED/ARCHIVED)
  recent_results?: RecentResult[]; // newest-first, cap 5; empty until first round settles in-process
}

export interface Wallet {
  available: Money;
  reserved: Money;
}

export interface Bet {
  id: string;
  bettor_id: string;
  round_id: string;
  client_key: string;
  selections: Selection[];
  stake: Money;
  accepted_odds: OddsValue;
  status: BetStatus;
  payout: Money;
  accepted_at: string;
  settled_at?: string;
}

export interface SelectionBet {
  selection: Selection;
  displayed_odds: OddsValue;
}

export interface BetRequest {
  bettor_id: string;
  round_id: string;
  client_key: string;
  stake: Money;
  currency: string;
  selections: SelectionBet[];
}

export interface Receipt {
  bet: Bet;
  replay: boolean;
}

// LiveEvent is the SSE payload pushed on every round state change. It carries
// only the new state (plus commit/seed when relevant); the client refetches the
// full snapshot to stay authoritative.
export interface LiveEvent {
  type: "state";
  round_id: string;
  state: RoundState;
  commit?: string;
  seed?: string;
}

// ApiError is the JSON body returned for a rejected request.
export interface ApiError {
  error: string; // machine code, e.g. "INSUFFICIENT_FUNDS"
  detail: string;
}
