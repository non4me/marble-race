-- 0001_init: wallets, ledger, bets. Money is BIGINT minor units; the CHECK
-- constraints are the database-level twin of wallet.ErrInsufficient (WALLET-8).

CREATE TABLE IF NOT EXISTS wallets (
    bettor_id TEXT PRIMARY KEY,
    available BIGINT NOT NULL DEFAULT 0 CHECK (available >= 0),
    reserved  BIGINT NOT NULL DEFAULT 0 CHECK (reserved  >= 0)
);

CREATE TABLE IF NOT EXISTS ledger_entries (
    id              BIGSERIAL PRIMARY KEY,
    bettor_id       TEXT   NOT NULL,
    kind            TEXT   NOT NULL,
    delta_available BIGINT NOT NULL,
    delta_reserved  BIGINT NOT NULL,
    available       BIGINT NOT NULL,
    reserved        BIGINT NOT NULL,
    ref             TEXT   NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ledger_by_bettor ON ledger_entries (bettor_id, id);

CREATE TABLE IF NOT EXISTS bets (
    id            TEXT PRIMARY KEY,
    bettor_id     TEXT   NOT NULL,
    round_id      TEXT   NOT NULL,
    client_key    TEXT   NOT NULL,
    selections    JSONB  NOT NULL,
    stake         BIGINT NOT NULL,
    accepted_odds BIGINT NOT NULL,
    status        TEXT   NOT NULL,
    payout        BIGINT NOT NULL DEFAULT 0,
    accepted_at   TIMESTAMPTZ NOT NULL,
    settled_at    TIMESTAMPTZ,
    -- idempotency key for AcceptBet (BET-7).
    UNIQUE (bettor_id, client_key)
);
CREATE INDEX IF NOT EXISTS bets_by_round  ON bets (round_id);
CREATE INDEX IF NOT EXISTS bets_by_bettor ON bets (bettor_id, accepted_at DESC);
