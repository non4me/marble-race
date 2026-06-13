// REST client for the marbled API. Every call returns parsed JSON or throws a
// RequestError carrying the server's machine code so callers can branch on it
// (e.g. SLIPPAGE_EXCEEDED -> re-price and reconfirm).

import type { ApiError, Bet, BetRequest, Receipt, Snapshot, Wallet } from "./types";

export class RequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, detail: string) {
    super(detail || code);
    this.name = "RequestError";
    this.status = status;
    this.code = code;
  }
}

async function parse<T>(resp: Response): Promise<T> {
  const text = await resp.text();
  const body = text ? JSON.parse(text) : {};
  if (!resp.ok) {
    const e = body as ApiError;
    throw new RequestError(resp.status, e.error ?? "UNKNOWN", e.detail ?? resp.statusText);
  }
  return body as T;
}

export async function getState(): Promise<Snapshot> {
  return parse<Snapshot>(await fetch("/api/state"));
}

export async function getWallet(bettor: string): Promise<Wallet> {
  return parse<Wallet>(await fetch(`/api/wallet?bettor=${encodeURIComponent(bettor)}`));
}

export async function getHistory(bettor: string): Promise<Bet[]> {
  const bets = await parse<Bet[] | null>(await fetch(`/api/history?bettor=${encodeURIComponent(bettor)}`));
  return bets ?? [];
}

export async function credit(bettor: string, amount: number): Promise<Wallet> {
  return parse<Wallet>(
    await fetch("/api/credit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bettor, amount }),
    }),
  );
}

export async function placeBet(req: BetRequest): Promise<Receipt> {
  return parse<Receipt>(
    await fetch("/api/bets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    }),
  );
}
