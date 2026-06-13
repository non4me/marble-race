---
id: marble-race-betting
domain: gambling/sports-betting
version: 1.0
status: forward-design
license_basis: EU mutual-betting (zakłady wzajemne / sports betting)
related_specs: []
---

# Marble Race Betting

## Purpose

Allow licensed bookmaker operators to offer mutual-betting markets on the outcome of deterministic, server-simulated marble races, exposed to bettors via terminals, tablets, and web. The system must be reproducible (provably fair), auditable, and compliant with EU mutual-betting frameworks (PL `zakłady wzajemne` baseline, portable to DE / UK / IT / ES / CZ).

## Ubiquitous Language

- **Race**: a single competition event with a fixed start time, fixed pool of competing Marbles, deterministic outcome, and associated Markets.
- **Round**: the full lifecycle around a Race — pre-betting, betting-open, racing, settled. One Race per Round.
- **Marble**: a competitor in a Race, identified by an integer ID `1..N` within the Race, with associated display properties (color, number, name) and Form.
- **Form**: a per-Marble parameter influencing its expected performance in a given Race. Revealed to bettors before betting opens; used by the Odds Engine to compute prior probabilities. Drawn from a bounded distribution at Race-Descriptor generation time.
- **Track**: the physical geometry and rules governing how Marbles move. Identified by `track_id` + `track_version`. Same `track_id+version` ⇒ mechanically identical races.
- **Seed**: cryptographic input that, with Track and initial conditions, fully determines a Race outcome. Composed of `server_seed` and `nonce`; optionally combined with `client_seed` if provably-fair contributions are enabled.
- **Race Descriptor**: full set of pre-race information visible to bettors — Marble list with Form, track id/version, scheduled start, available Markets with opening odds, committed hash of `server_seed`.
- **Market**: a wager type on a Race (e.g. WINNER, TOP_3, CHECKPOINT_LEADER_1).
- **Selection**: a specific outcome within a Market (e.g. WINNER:marble_3, ODD_EVEN:odd).
- **Bet**: a bettor's wager on one or more Selections with a stake and the odds value recorded at acceptance.
- **Odds**: decimal multiplier — payout per unit stake on a winning Selection.
- **Margin**: operator structural advantage; amount by which sum-of-implied-probabilities of all Selections in a Market exceeds 1.0.
- **Checkpoint**: a predefined point on the Track at which positional ranking is recorded. Each Track defines a fixed ordered list of Checkpoints; the last is FINISH.
- **Virtual Race Time**: the time coordinate inside a Race simulation. Begins at 0 on `RACING` entry, advances monotonically until FINISH.
- **Stake**: monetary amount risked on a Bet, in operator-currency minor units (e.g. PLN grosze).
- **Payout**: monetary amount credited to bettor on a winning Selection; `stake × odds-at-acceptance`.
- **Wallet**: bettor monetary account; has Available balance and Reserved balance.
- **Stake Tax Rate**: jurisdiction-specific levy on each accepted stake (PL: 12% turnover).
- **Slippage Tolerance**: max permissible difference between displayed odds at submission and current Market odds at acceptance, per Market.

## System Contract

**Inputs at system boundary**
- Bettor bet submissions (selections, stake, displayed odds, idempotency key).
- Bettor lifecycle events (deposits, withdrawals, self-exclusion, limit changes).
- Operator configuration (markets enabled per jurisdiction, margins, betting window duration, round interval, limit defaults).
- System time (trusted, monotonic, used for sequencing).
- Cryptographic randomness (for `server_seed` generation).

**Outputs at system boundary**
- Settled bet ledger entries.
- Wallet ledger entries.
- Audit log entries (append-only, hash-chained).
- Tax reporting feed (per accepted stake).
- Race playback feed (race descriptor + revealed seed + outcome timeline) for client rendering.
- Real-time odds and round-state updates.

**Preconditions (must hold at bet acceptance time)**
- Bettor is KYC-verified and ≥ 18 years old.
- Bettor is not present in the jurisdiction's self-exclusion register.
- Round targeted by the bet is in an acceptance state for the Selection's Market.
- Bettor's Available balance ≥ stake.

**Postconditions**
- Every accepted Bet is recorded immutably with the exact odds at acceptance.
- Every Race is reproducible from its revealed seed and Track version.
- Every settled Bet's outcome is derivable from the Race Outcome and the Bet's Selections without further input.

**Global invariants**
- A Bet's odds value never changes after acceptance.
- A Race Outcome never changes after `BETTING_CLOSED`.
- For each Round: `sum(payouts) ≤ sum(stakes) × max_odds_in_round`.
- Every state transition is recorded in the audit log; the audit chain hashes verify.

## Module Overview

These are the logical modules the spec is organized around. They map one-to-one to bounded contexts in implementation.

1. **Round Lifecycle** — owns the Round state machine and round-level timing.
2. **Race Generator** — deterministic simulator producing Race Outcome from Race Descriptor + Seed.
3. **Markets Catalog** — defines which Markets exist, their Selections, and their resolution events.
4. **Odds Engine** — computes prior probabilities (offline Monte Carlo) and live odds (in-running ticks).
5. **Bet Gateway** — validates and accepts Bets; owns Bet Ledger.
6. **Settlement Engine** — resolves Bets against Race Outcome timeline.
7. **Wallet** — Available/Reserved balance management; owns Wallet Ledger.
8. **Player Limits & Responsible Gambling** — enforces limits, cool-downs, self-exclusion.
9. **Audit & Compliance** — append-only audit log; tax reporting feed.

## Business Rules

Rules are numbered sequentially; prefixes indicate module.

### Round Lifecycle (ROUND)

1. **ROUND-1**: A Round begins in `SCHEDULED` state at a fixed clock time, set by the operator's Round Interval (typically 90–120 seconds).
2. **ROUND-2**: On entering `SCHEDULED`, the system generates the Race Descriptor: Track, Marble pool, Marble Form values, and `server_seed`. The `server_seed` is held secret; only its hash is published.
3. **ROUND-3**: A Round transitions from `SCHEDULED` to `BETTING_OPEN` at the scheduled betting window start.
4. **ROUND-4**: The Betting Window stays open for a configured duration (default 30 seconds).
5. **ROUND-5**: A Round transitions from `BETTING_OPEN` to `BETTING_CLOSED` at the scheduled close time. No further PRE_RACE bets are accepted.
6. **ROUND-6**: On entering `BETTING_CLOSED`, the system runs the Race simulation deterministically and produces the full Race Outcome.
7. **ROUND-7**: A Round transitions from `BETTING_CLOSED` to `RACING` immediately after simulation completes.
8. **ROUND-8**: During `RACING`, the system reveals the Race Outcome progressively to clients in lockstep with Virtual Race Time. IN_RUNNING Markets open/close based on Virtual Race Time.
9. **ROUND-9**: A Round transitions from `RACING` to `SETTLED` when Virtual Race Time reaches FINISH and all IN_RUNNING markets have closed and resolved.
10. **ROUND-10**: On entering `SETTLED`, the `server_seed` is revealed in plaintext.
11. **ROUND-11**: A Round transitions from `SETTLED` to `ARCHIVED` after a Settlement Cool-Down period (default 5–10 seconds).
12. **ROUND-12**: A Round in `ARCHIVED` state is immutable.
13. **ROUND-13**: Between two consecutive Rounds, a Mandatory Cool-Down of ≥ 30 wall-clock seconds applies before the next `BETTING_OPEN`.

### Race Generation (RACE)

14. **RACE-1**: A Race Outcome is fully determined by `(track_id, track_version, server_seed, marble_count, form_distribution_id)`.
15. **RACE-2**: Marble Form values are drawn deterministically from the configured Form distribution, seeded by `server_seed`.
16. **RACE-3**: The Race simulation is deterministic: identical Race Descriptor inputs produce byte-identical Race Outcomes across all software versions sharing the same `track_version`.
17. **RACE-4**: A `track_version` change requires a new certification cycle and constitutes a different product for regulatory purposes.
18. **RACE-5**: The `server_seed` is committed (cryptographic hash published) before `BETTING_OPEN` and revealed in plaintext on entering `SETTLED`.
19. **RACE-6**: If the simulation produces a malformed outcome (sanity-check fail), the Round is voided per the Settlement decision table.

### Markets Catalog (MARKET)

20. **MARKET-1**: A Market is either `PRE_RACE` (resolves at FINISH) or `IN_RUNNING` (resolves at a specific Checkpoint).
21. **MARKET-2**: A PRE_RACE Market opens at `BETTING_OPEN` and closes at `BETTING_CLOSED`.
22. **MARKET-3**: An IN_RUNNING Market opens at `BETTING_OPEN` (or later, operator-configurable) and closes when its target Checkpoint is reached in Virtual Race Time.
23. **MARKET-4**: Each Selection maps unambiguously to an outcome derivable from the Race Outcome timeline.

Decision table — supported Markets:

| market_code           | type        | selections                          | resolution event                     |
|-----------------------|-------------|-------------------------------------|--------------------------------------|
| WINNER                | PRE_RACE    | one per Marble                      | Marble first across FINISH           |
| TOP_3                 | PRE_RACE    | one per Marble                      | Marble in top 3 at FINISH            |
| FORECAST              | PRE_RACE    | ordered pairs (1st, 2nd)            | exact 1st–2nd at FINISH              |
| TRICAST               | PRE_RACE    | ordered triples                     | exact 1st–2nd–3rd at FINISH          |
| HEAD_TO_HEAD          | PRE_RACE    | two selected Marbles                | better finishing position wins       |
| WINNER_ODD_EVEN       | PRE_RACE    | ODD, EVEN                           | parity of WINNER's marble ID         |
| SUM_TOP3_OU           | PRE_RACE    | OVER threshold, UNDER threshold     | sum of top-3 marble IDs vs threshold |
| CHECKPOINT_LEADER_k   | IN_RUNNING  | one per Marble                      | Marble first at Checkpoint k         |
| TOTAL_OVERTAKES_OU    | IN_RUNNING  | OVER threshold, UNDER threshold     | count of position swaps vs threshold |
| LEADER_HOLDS_k        | IN_RUNNING  | YES, NO                             | CP_k leader is in top 3 at FINISH    |

### Odds Engine (ODDS)

24. **ODDS-1**: Each Market has a configured Margin (operator parameter, typically 5–15%).
25. **ODDS-2**: Prior probabilities for each Selection are computed by Monte Carlo over the prior distribution of Forms and seeds, with `N ≥ 100_000` samples per Track version. Results cached per `(track_version, form_distribution_id)`.
26. **ODDS-3**: After a specific Race Descriptor is generated, prior probabilities are conditioned on the realized Form values to produce per-Race priors.
27. **ODDS-4**: Decimal odds for a Selection are computed as `(1 / per_race_prior) / (1 + margin)`, rounded to two decimals, with a floor of 1.01.
28. **ODDS-5**: IN_RUNNING odds are updated each time Virtual Race Time crosses a configured update tick (default every 1 virtual second), based on real-time positional state and the precomputed RaceOutcome tail.
29. **ODDS-6**: Odds presented to a bettor at submission are the binding odds for that bet, subject to ODDS-7.
30. **ODDS-7**: At acceptance, current Market odds are compared to submitted odds. If the absolute difference exceeds the Market's Slippage Tolerance, the bet is rejected; otherwise it is accepted at the submitted odds.

### Bet Acceptance (BET)

31. **BET-1**: A Bet submission specifies bettor ID, round ID, list of Selections each with displayed odds, stake amount, currency, and a client idempotency key.
32. **BET-2**: A Bet is accepted only if all of: (a) Round/Market is in an acceptance state; (b) Bettor's Available balance ≥ stake; (c) Bettor passes all Player Limit checks; (d) Bettor is not self-excluded; (e) submitted odds within Slippage Tolerance per ODDS-7.
33. **BET-3**: On acceptance, the stake is debited from Available and added to Reserved atomically.
34. **BET-4**: On acceptance, the Stake Tax is computed and recorded against the Bet as an operator-side liability; it is **not** charged to the bettor.
35. **BET-5**: A rejected Bet produces a typed Rejection Reason; no monetary state changes occur.
36. **BET-6**: A multi-Selection Bet (combo) is accepted as one Bet whose effective odds are the product of the individual Selection odds; it settles WIN only if all Selections settle WIN.
37. **BET-7**: Bet acceptance is idempotent on `(bettor_id, client_bet_id)`. Retries within the idempotency window return the original acceptance result without re-debiting.
38. **BET-8**: A Bet's `accepted_odds` are immutable after acceptance.
39. **BET-9**: A Bet's `accepted_at` timestamp is set from server monotonic time and is used to break ordering ties in audit replay.

### Settlement (SETTLE)

40. **SETTLE-1**: A PRE_RACE Bet is settled when its Round enters `SETTLED`.
41. **SETTLE-2**: An IN_RUNNING Bet is settled when its target Checkpoint is reached in Virtual Race Time, **not** at Round `SETTLED`.
42. **SETTLE-3**: WIN settlement: payout = stake × accepted_odds is credited to Available; the stake is removed from Reserved.
43. **SETTLE-4**: LOSS settlement: the stake is removed from Reserved; no credit.
44. **SETTLE-5**: VOID settlement: the stake is returned to Available with no margin charge; no tax credit/debit.
45. **SETTLE-6**: A Bet that hits any void trigger (see decision table) is settled VOID regardless of the underlying outcome.

Decision table — VOID triggers:

| trigger                                                       | scope of void                            |
|---------------------------------------------------------------|------------------------------------------|
| Simulation produces a malformed outcome (sanity fail)         | all bets on the Round                    |
| Marble is technically disqualified by Track rules             | bets where that Marble is a Selection    |
| Race playback feed cannot be published within SLA             | all bets on the Round                    |
| Operator manually cancels the Round (regulator instruction)   | all bets on the Round                    |
| Audit chain integrity violation detected on the Round         | all bets on the Round                    |
| All other terminations                                        | normal WIN/LOSS resolution               |

### Wallet (WALLET)

46. **WALLET-1**: A Wallet has two non-negative balances: Available and Reserved.
47. **WALLET-2**: Available + Reserved is the bettor's total balance for reporting purposes.
48. **WALLET-3**: Bet acceptance mutation: `Available -= stake; Reserved += stake`.
49. **WALLET-4**: Bet WIN settlement mutation: `Reserved -= stake; Available += stake × accepted_odds`.
50. **WALLET-5**: Bet LOSS settlement mutation: `Reserved -= stake`.
51. **WALLET-6**: Bet VOID settlement mutation: `Reserved -= stake; Available += stake`.
52. **WALLET-7**: All wallet mutations are atomic and produce a wallet-ledger entry.
53. **WALLET-8**: A wallet operation that would cause either balance to go negative is rejected; no state change.

### Player Limits & Responsible Gambling (LIMIT)

54. **LIMIT-1**: Each Bettor has configurable per-jurisdiction limits: Single Bet Maximum, Daily Stake Cap, Daily Loss Cap, Session Time Cap, Session Stake Cap.
55. **LIMIT-2**: A Bet that would cause any limit to be exceeded is rejected with reason `LIMIT_EXCEEDED:{limit_code}`.
56. **LIMIT-3**: A Bettor may unilaterally lower any limit; the change is effective immediately.
57. **LIMIT-4**: A Bettor may unilaterally raise any limit; the change is effective only after a Cool-Down period (default 24 hours).
58. **LIMIT-5**: The system queries the jurisdiction's self-exclusion register at every bet acceptance; a positive hit hard-rejects the bet regardless of other state.
59. **LIMIT-6**: If the self-exclusion register is unreachable, the system fails closed (rejects all bet acceptances) until the register is reachable.

### Audit & Compliance (AUDIT)

60. **AUDIT-1**: Every state transition (Round, Bet, Wallet) produces an append-only audit log entry, sequenced by a monotonic counter and content-chained by hash.
61. **AUDIT-2**: Audit log retention is ≥ 5 years; configurable per jurisdiction.
62. **AUDIT-3**: The system supports point-in-time reconstruction: given an audit cursor and the revealed seed of any Round, the full Race and bet ledger can be replayed.
63. **AUDIT-4**: Per accepted Bet, a tax record is emitted to the operator's tax reporting feed within 24 hours.
64. **AUDIT-5**: An audit chain integrity check is run at every Round boundary; a failure halts all state changes until manually cleared.

## Behavior

```
Scenario: Happy path — pre-race winner bet wins
  Given a Round in BETTING_OPEN with marble pool [1..8]
  And current WINNER:marble_3 odds are 6.50
  And bettor has Available balance 100 PLN
  When bettor submits stake 10 PLN on WINNER:marble_3 at odds 6.50
  Then the bet is accepted
  And bettor's Available balance is 90 PLN
  And bettor's Reserved balance is 10 PLN
  When the Round reaches SETTLED with marble_3 winning
  Then the bet is settled WIN
  And bettor's Available balance is 90 + (10 × 6.50) = 155 PLN
  And bettor's Reserved balance is 0 PLN

Scenario: In-running checkpoint bet settles before race ends
  Given a Round in RACING at virtual time 10s
  And CHECKPOINT_LEADER_2 market is open
  And current CHECKPOINT_LEADER_2:marble_5 odds are 8.00
  And bettor has Available 50 PLN, Reserved 0 PLN
  When bettor submits stake 5 PLN on CHECKPOINT_LEADER_2:marble_5
  And virtual time reaches Checkpoint 2 with marble_5 in first
  Then the bet is settled WIN immediately at Checkpoint 2
  And bettor's Available is 45 + 40 = 85 PLN
  And the Round is still in RACING

Scenario: Bet rejected — odds changed beyond slippage tolerance
  Given a Round in BETTING_OPEN
  And current WINNER:marble_3 odds are 6.50
  And Slippage Tolerance for WINNER is 0.00
  When bettor submits stake 10 PLN on WINNER:marble_3 at displayed odds 7.10
  Then the bet is rejected with reason ODDS_CHANGED
  And no wallet mutation occurs

Scenario: Bet rejected — self-excluded bettor
  Given a Round in BETTING_OPEN
  And bettor is listed in the self-exclusion register
  When bettor submits any bet
  Then the bet is rejected with reason SELF_EXCLUDED
  And the rejection is recorded in the audit chain

Scenario: Round voided — simulation sanity failure
  Given a Round transitioning from BETTING_CLOSED to RACING
  And simulation outputs a Race Outcome failing the sanity check
  When the Round is voided
  Then all accepted Bets on the Round are settled VOID
  And all stakes are returned to Available
  And the Round transitions directly to SETTLED with void_reason SIMULATION_FAILED
  And the operator incident channel receives an alert

Scenario: Idempotent retry — duplicate client submission
  Given bettor's first submission with client_bet_id "abc" was accepted
  When bettor's client retries the same submission with client_bet_id "abc" within the idempotency window
  Then no second debit occurs
  And the original acceptance result is returned

Scenario: Daily loss cap reached mid-round
  Given bettor has Daily Loss Cap 200 PLN
  And bettor's accumulated losses today are 195 PLN
  When bettor submits any bet whose worst-case incremental loss exceeds 5 PLN
  Then the bet is rejected with reason LIMIT_EXCEEDED:DAILY_LOSS_CAP

Scenario: Combo bet — one selection loses
  Given bettor submitted a combo Bet with two Selections at odds 3.00 and 4.00, stake 5 PLN
  When the first Selection settles WIN and the second settles LOSS
  Then the combo Bet settles LOSS
  And no payout is credited

Scenario: Provably-fair third-party verification
  Given a Round in SETTLED with revealed server_seed S
  And the published Race Descriptor for that Round
  When an external party recomputes hash(S) and compares to the pre-betting commit
  Then the hashes match
  When the external party runs the certified simulator with S and the published track_version
  Then the resulting Race Outcome matches the published Race Outcome byte-for-byte

Scenario: Bettor lowers their own daily stake cap
  Given bettor has Daily Stake Cap 500 PLN
  When bettor sets Daily Stake Cap to 100 PLN
  Then the new cap of 100 PLN is effective immediately
  And subsequent bets are subject to the lower cap

Scenario: Bettor raises their own daily stake cap
  Given bettor has Daily Stake Cap 100 PLN
  When bettor requests Daily Stake Cap 500 PLN
  Then the new cap is queued, effective after the configured 24-hour cool-down
  And bets in the interim are subject to the existing 100 PLN cap
```

## Side Effects

- **writes** (durable):
  - `bet_ledger`: every Bet acceptance, settlement, void.
  - `wallet_ledger`: every monetary state change.
  - `audit_log`: every state transition; append-only, hash-chained.
  - `round_outcomes`: revealed seed, full timeline, settlement summary.
- **emits** (internal events):
  - `RoundStateChanged{round_id, from, to, at}`
  - `BetAccepted{bet_id, bettor_id, round_id, selections, accepted_odds, stake, stake_tax}`
  - `BetSettled{bet_id, outcome, payout, reason?}`
  - `OddsUpdated{round_id, market_code, snapshot}`
  - `WalletMutated{bettor_id, delta_available, delta_reserved, reason}`
- **calls** (external):
  - Self-exclusion register (PL CRG / DE OASIS / etc.) at every bet acceptance.
  - KYC provider on onboarding and on demand.
  - Tax reporting feed for accepted-stake records.
  - Identity provider for bettor authentication.
- **reads** (external):
  - System clock (monotonic).
  - Cryptographic randomness for `server_seed`.
- **publishes** (read APIs to clients):
  - Live odds stream per Round.
  - Round state stream.
  - Race playback feed (paced to Virtual Race Time post-`BETTING_CLOSED`).

## Error Behavior

Each error is a **typed Rejection Reason** in domain terms, not a language-level exception.

| trigger                                                          | reason code                       |
|------------------------------------------------------------------|-----------------------------------|
| Submission references a closed Market                            | `MARKET_CLOSED`                   |
| Submission references a Round not in acceptance state            | `ROUND_NOT_OPEN`                  |
| Submission has invalid Selection format                          | `INVALID_SELECTION`               |
| Submission stake below minimum or above maximum                  | `STAKE_OUT_OF_RANGE`              |
| Submission with insufficient Available balance                   | `INSUFFICIENT_FUNDS`              |
| Submitted odds outside Slippage Tolerance                        | `ODDS_CHANGED`                    |
| Submission failing a Player Limit                                | `LIMIT_EXCEEDED:{limit_code}`     |
| Submission by self-excluded bettor                               | `SELF_EXCLUDED`                   |
| Self-exclusion register unreachable                              | `COMPLIANCE_UNAVAILABLE`          |
| Simulation produces malformed outcome                            | (incident) `SIMULATION_FAILED`    |
| Audit chain hash mismatch                                        | (incident) `AUDIT_INTEGRITY_VIOLATION` — halts all state changes |
| Race playback SLA breach                                         | (incident) `PLAYBACK_SLA_BREACH`  |

## Anti-Examples / Patterns NOT to Implement

- **Re-quoting odds after acceptance.** Some bookmakers accept and then reduce the payout citing "actual" odds. This system MUST NOT do that. Odds at acceptance are binding. Slippage rejection happens BEFORE acceptance.
- **Client-side authoritative state.** The client MUST NOT determine bet acceptance, odds resolution, or outcomes. All authority is server-side; clients render state pushed by the server.
- **Pre-revealing `server_seed`.** The seed MUST NOT leave the server (or be derivable from any published data) until the Round enters `SETTLED`. Any in-flight reveal compromises fairness.
- **Mutating Bet records.** Bet records are append-only after acceptance. Corrections happen via VOID + new Bet, never by overwriting.
- **Per-bettor odds.** Odds are uniform across all bettors viewing a Market at the same instant. Differential odds based on bettor profile are forbidden.
- **Hidden margin.** Margin per Market must be derivable from published odds; the system MUST NOT apply a hidden margin to certain bettors or certain bet sizes.
- **Silent cancellation.** Voiding must produce a typed reason in the bet ledger and audit log; no silent cancellations.
- **Holding IN_RUNNING bet settlement until race ends.** IN_RUNNING bets settle at their target Checkpoint, not at race end. Delaying defeats the product premise.
- **Coupling Race simulation to wall-clock.** The simulation must be a pure function of `(track, seed, descriptor)`. Wall-clock time controls only when the result is *revealed*, never what it is.

## Open Questions

These require product/legal decisions before implementation can proceed.

- `@needs-legal` Stake Tax recording granularity: per bet, per round, per day, or per reporting period? Affects ledger schema.
- `@needs-product` Concrete Track designs: how many tracks, rotation cadence, visual identity. Determines initial certification scope.
- `@needs-product` Form distribution shape: visible as a "form table" (like horse racing) or a single number per marble? Affects UI shape and bettor mental model.
- `@needs-legal` Mandatory Cool-Down floor per jurisdiction: PL has no explicit floor for virtual products; DE requires ≥ 5s between virtual events; need a per-jurisdiction lookup table.
- `@needs-product` IN_RUNNING odds update frequency: every 1 virtual second vs every Checkpoint. Affects feel and bandwidth.
- `@needs-product` Combo (multi-Selection) bets in v1, or pre-race-singles-only?
- `@needs-legal` RTP disclosure requirements per jurisdiction (NL explicitly requires it for virtual products).
- `@needs-product` Whether to enable `client_seed` contribution for provably-fair, or use server-only seed with public commit/reveal.

## Out of Scope (v1)

- Multiplayer features (lobbies, friend bets, in-product chat).
- Bonus engine (free bets, deposit bonuses, cashback).
- Cash-out mid-bet (selling a position back before settlement).
- Bettor-vs-bettor exchange model.
- Marble career persistence across races (carrying Form like a real horse).
- Real-money tournaments and leaderboards.
- Native mobile apps. (Terminal / tablet / web only in v1.)
