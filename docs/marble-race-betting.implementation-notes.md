# Marble Race Betting — Implementation Notes

These notes are explicitly tied to the chosen v1 stack: **Go backend, React frontend**. They complement `marble-race-betting.spec.md` but do not bind it — the spec is platform-agnostic. If migration ever happens, this file is discarded and replaced.

## Backend (Go)

### Services / bounded contexts

One Go module per spec module. All services share a small `pkg/domain` for value types (`Money`, `MarbleID`, `RoundID`, `BetID`, `OddsValue`, `Seed`).

| service               | spec module             | owns                                    |
|-----------------------|-------------------------|-----------------------------------------|
| `round-orchestrator`  | Round Lifecycle         | Round state machine; round timing       |
| `race-simulator`      | Race Generator          | Pure deterministic simulator            |
| `markets-catalog`     | Markets Catalog         | Market/Selection definitions (static)   |
| `odds-engine`         | Odds Engine             | Priors (boot-time MC); live odds        |
| `bet-gateway`         | Bet Acceptance          | Bet validation + Bet Ledger             |
| `settlement-engine`   | Settlement              | Outcome → BetSettled emission           |
| `wallet`              | Wallet                  | Available/Reserved + Wallet Ledger      |
| `compliance-gateway`  | Player Limits & RG      | CRG, KYC, limit checks                  |
| `audit`               | Audit & Compliance      | Append-only audit log + hash chain      |
| `tax-reporter`        | Audit & Compliance      | Daily batched tax feed                  |

### Determinism contract for `race-simulator`

The simulator is a **pure function**: `Simulate(desc RaceDescriptor, seed Seed) RaceOutcome`. Hard rules:

- Fixed-step physics (default 240 Hz). No wall-clock dependency anywhere inside.
- RNG is ChaCha20 seeded by `server_seed`. Document the exact stream and skip rules.
- Float ops audited. If certification lab (GLI/BMM) pushes back, switch positions to fixed-point. Plan for it from day one — wrap positions in a `Position` type that hides the representation.
- Ship a CLI: `mr-replay --seed S --track-version V --descriptor desc.json --out outcome.json`. Regulators must be able to reproduce any race offline.
- Golden tests: a frozen set of `(track_version, seed) → outcome.json` pairs in CI. Any diff fails the build and forces a `track_version` bump.

### Storage

- **Postgres** for transactional state: rounds, bets, wallets, limits, settlement records. Use advisory locks per `bettor_id` for wallet ops and per `round_id` for round transitions.
- **Audit log**: either a dedicated Postgres table (append-only constraint via trigger) or NATS JetStream with replay. Each record carries `prev_hash` and `content_hash` — chain validated at every Round boundary (AUDIT-5).
- **Redis** for hot-path live odds, live round state, idempotency keys (with TTL ~ Round Interval × 3).
- **Object storage (S3-compatible)** for race playback blobs (full timeline per round).

### Internal communication

- **NATS JetStream** as event bus. Exactly-once semantics via JS acks + idempotency at consumer side. Subjects mirror spec event names (`round.state_changed`, `bet.accepted`, etc.).
- **Synchronous gRPC** only where strictly needed: bet acceptance → wallet debit (must be tx-atomic), bet acceptance → compliance gateway.
- All else is event-driven (read models per service).

### API surface for clients

- **WebSocket** per bettor session: round state, live odds, race playback frames, wallet state. Default codec MessagePack, JSON fallback for debugging.
- **HTTP** for: bet submission (POST with `Idempotency-Key` header per BET-7), bet history, limits management, wallet history.
- All state-changing endpoints require a client-provided idempotency key.

### Bet acceptance atomicity (critical path)

```
BEGIN tx
  SELECT FOR UPDATE wallet WHERE bettor_id = X
  check compliance (cached short-TTL if just verified)
  check limits against wallet ledger today
  check market state from round-orchestrator (gRPC, < 5ms p99)
  check odds vs current odds from odds-engine
  INSERT bet_ledger (status=ACCEPTED)
  UPDATE wallet (Available -= stake, Reserved += stake)
  INSERT wallet_ledger
  INSERT audit_log (with prev_hash)
COMMIT
emit BetAccepted on bus
```

This is the only place in the system with multi-table tx semantics; everything else is event-sourced.

### Round orchestrator HA

- Leader election via Postgres advisory lock or etcd lease.
- The leader drives the Round clock; followers tail the event stream and can take over within < 2s.
- Race simulation runs on the leader; outcome is published to followers via JetStream before `RACING`.

### Operational

- OpenTelemetry traces tagged with `round_id`, `bet_id`, `bettor_id` (hashed).
- Structured JSON logs, no PII at default level.
- Secrets via Vault or KMS. `server_seed` generation uses an HSM-backed key for the commit signature.
- Health checks expose dependency status (NATS, Postgres, Redis, CRG, KYC).

## Frontend (React)

### Architecture

- Single SPA for terminal / tablet / web. Platform variant chosen at build time via env flag, runtime feature flags for fine details (kiosk mode, cashier sidebar).
- **State management**: Zustand. Three top stores: `roundStore`, `bettingStore`, `walletStore`. Avoid context-prop-drilling for live updates.
- **Server data**: a single `Connection` service abstracting WebSocket-first with REST fallback. Typed event streams via discriminated unions.

### Rendering the race

- 3D playback via **Babylon.js** (preferred) or Three.js. Run the deterministic physics locally for high FPS, seeded from the server-published initial state.
- Authority is the server's `RaceOutcome` timeline. Local render is **purely visual** — every Checkpoint, the local sim's position is reconciled against the authoritative checkpoint event from the server. Drift > 1 marble-diameter triggers a snap.
- 2D HUD layer (odds, markets, wallet, bet slip) is plain React.

### Components (top-level)

- `RoundView` — race playback area + state banner (countdown / racing / settled).
- `MarketsPanel` — list of open Markets with current odds; tapping a Selection opens BetSlip.
- `BetSlip` — accumulates Selections, computes potential payout, submits via idempotent POST.
- `WalletWidget` — Available / Reserved display; deposit/withdraw entry points.
- `LimitsScreen` — view and adjust limits; raise requests show queued-effective-at.
- `HistoryScreen` — past bets and rounds with replay link.

### Critical UX rules

These map directly to spec anti-examples; keep them sacred.

- Odds in the BetSlip are pinned to the moment of Selection. On submission, the request carries those exact odds. On `ODDS_CHANGED` rejection, show the new odds and require explicit re-confirmation. **Never** silently re-submit at the new odds.
- During `RACING`, betting UI for closed Markets greys out instantly when the close event arrives. Don't rely on client clock — server pushes Market state.
- Provably-fair surface: round ID, seed commit hash (pre-race), seed reveal (post-race), with copy-to-clipboard and a `Verify…` link to a static verifier page that runs the simulator in-browser via WASM.

### Terminal-specific

- Kiosk shell: Electron with `kiosk: true`, no system navigation. Disable F-keys and OS-level shortcuts.
- Touch hit targets ≥ 48 dp. No hover-dependent interactions.
- Idle timeout returns to an attract screen after 60s without input.
- Optional cashier sidebar for staff-assisted bets and ESC/POS ticket printing over USB.

### Tablet / web variants

- Same SPA bundle. Platform flag swaps layout components.
- Web variant adds: auth via secure cookies, responsible-gambling banner in compliance footer, RTP disclosure if jurisdiction requires it.

## Cross-cutting

### Provably-fair WASM verifier (recommended)

Compile the Go race simulator to WebAssembly. Host a static page that takes `(track_version, server_seed, race_descriptor)` and replays the race in the user's browser, displaying the resulting outcome and a checksum match against the published outcome. Cheap to build, strong trust signal, regulator-friendly.

### CI / certification gates

- Golden tests on the simulator must pass on every PR.
- A schema-diff job on the audit-log event types fails the build on any backward-incompatible change.
- A separate certification branch is kept clean: only changes that have been (or will be) submitted to GLI/BMM land there. Production deploys must be from a tagged certification-branch commit.

### Certification path (sequencing)

1. Pick lab early (GLI EU office, BMM, or eCOGRA).
2. Submit: simulator source, RNG documentation, statistical reports (NIST suite over outcome distribution at `N ≥ 1M`), audit log schema, replay tooling, RG/limits implementation.
3. Plan 8–16 weeks of certification on first product; later `track_version` revisions are faster.
4. Production go-live is gated on a per-jurisdiction approval, **not** the lab cert alone. PL Minister Finansów approval is a separate process keyed on the lab cert.

### Per-jurisdiction config (suggested shape)

```yaml
jurisdictions:
  PL:
    stake_tax_rate: 0.12
    self_exclusion_register: CRG
    mandatory_cooldown_seconds: 30
    rtp_disclosure_required: false
    limit_defaults:
      single_bet_max_minor: 100000
      daily_loss_cap_minor: 50000
      session_time_cap_seconds: 14400
  DE:
    stake_tax_rate: 0.0535
    self_exclusion_register: OASIS
    mandatory_cooldown_seconds: 5
    rtp_disclosure_required: true
    ...
```

This file drives the compliance gateway and several BetGateway checks. Keep it in version control, separate from code, reviewed jointly by product and legal.
