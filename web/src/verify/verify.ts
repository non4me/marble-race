// Provably-fair verification logic, independent of the DOM and the WASM loader
// (the simulator is injected) so it can be unit-tested. It proves two things
// about a settled round:
//   1. commitment: sha256(revealed seed bytes) equals the commit published
//      before betting opened — the server could not have changed the seed after
//      seeing bets.
//   2. determinism: re-running the open simulator on that seed reproduces the
//      published finishing order and every checkpoint ranking, exactly.

import type { RaceDescriptor } from "../api/types";

export interface VerifyInput {
  seedHex: string;
  commit: string;
  descriptor: RaceDescriptor;
  publishedFinish: number[];
  publishedCheckpoints: number[][];
}

export interface VerifyReport {
  commitOk: boolean;
  computedCommit: string;
  finishOk: boolean;
  checkpointsOk: boolean;
  computedFinish: number[];
  verified: boolean;
  error?: string;
}

// SimFn mirrors the WASM marbleSimulate signature.
export type SimResult = { ok: boolean; outcome?: string; error?: string };
export type SimFn = (seedHex: string, descriptorJSON: string) => SimResult;

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim().toLowerCase();
  if (clean.length === 0 || clean.length % 2 !== 0 || /[^0-9a-f]/.test(clean)) {
    throw new Error("invalid hex");
  }
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function arraysEqual(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function nestedEqual(a: number[][], b: number[][]): boolean {
  return a.length === b.length && a.every((row, i) => arraysEqual(row, b[i]));
}

// verifyRound runs both checks and returns a report. simulate is injected (the
// WASM function in production, a stub in tests).
export async function verifyRound(input: VerifyInput, simulate: SimFn): Promise<VerifyReport> {
  const base: VerifyReport = {
    commitOk: false,
    computedCommit: "",
    finishOk: false,
    checkpointsOk: false,
    computedFinish: [],
    verified: false,
  };

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = hexToBytes(input.seedHex);
  } catch {
    return { ...base, error: "Seed is not valid hex." };
  }

  const computedCommit = await sha256Hex(bytes);
  const commitOk = computedCommit === input.commit.trim().toLowerCase();

  const sim = simulate(input.seedHex, JSON.stringify(input.descriptor));
  if (!sim.ok || !sim.outcome) {
    return { ...base, computedCommit, commitOk, error: sim.error ?? "Simulation failed." };
  }

  let outcome: { finish: number[]; checkpoints: number[][] };
  try {
    outcome = JSON.parse(sim.outcome);
  } catch {
    return { ...base, computedCommit, commitOk, error: "Could not parse simulator output." };
  }

  const finishOk = arraysEqual(outcome.finish, input.publishedFinish);
  const checkpointsOk = nestedEqual(outcome.checkpoints ?? [], input.publishedCheckpoints ?? []);

  return {
    commitOk,
    computedCommit,
    finishOk,
    checkpointsOk,
    computedFinish: outcome.finish,
    verified: commitOk && finishOk && checkpointsOk,
  };
}
