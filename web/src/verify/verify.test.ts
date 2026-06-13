import { describe, expect, it } from "vitest";
import type { RaceDescriptor } from "../api/types";
import { arraysEqual, hexToBytes, nestedEqual, sha256Hex, verifyRound, type SimFn } from "./verify";

const descriptor: RaceDescriptor = {
  track_id: "oval",
  track_version: "v1",
  marble_count: 3,
  forms: [1, 0, -1],
};

describe("hexToBytes", () => {
  it("decodes lowercase hex", () => {
    expect(Array.from(hexToBytes("00ff10"))).toEqual([0, 255, 16]);
  });
  it("rejects odd-length and non-hex", () => {
    expect(() => hexToBytes("abc")).toThrow();
    expect(() => hexToBytes("zz")).toThrow();
  });
});

describe("sha256Hex", () => {
  it("matches the known digest of the empty input", async () => {
    // sha256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    expect(await sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });
});

describe("array equality", () => {
  it("compares flat arrays", () => {
    expect(arraysEqual([1, 2, 3], [1, 2, 3])).toBe(true);
    expect(arraysEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(arraysEqual([1, 2, 3], [1, 9, 3])).toBe(false);
  });
  it("compares nested arrays", () => {
    expect(nestedEqual([[1, 2], [3]], [[1, 2], [3]])).toBe(true);
    expect(nestedEqual([[1, 2]], [[1, 3]])).toBe(false);
  });
});

describe("verifyRound", () => {
  // Known seed/commit pair: sha256(0x01) = ... compute once.
  // 0x01 -> sha256 = 4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a
  const seedHex = "01";
  const commit = "4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a";

  const okSim = (finish: number[], cps: number[][]): SimFn => () => ({
    ok: true,
    outcome: JSON.stringify({ finish, checkpoints: cps, timeline: [] }),
  });

  it("verifies when commit matches and outcome reproduces", async () => {
    const report = await verifyRound(
      { seedHex, commit, descriptor, publishedFinish: [2, 1, 3], publishedCheckpoints: [[2, 1, 3]] },
      okSim([2, 1, 3], [[2, 1, 3]]),
    );
    expect(report.verified).toBe(true);
    expect(report.commitOk).toBe(true);
    expect(report.finishOk).toBe(true);
    expect(report.checkpointsOk).toBe(true);
    expect(report.computedCommit).toBe(commit);
  });

  it("flags a commit mismatch (tampered seed)", async () => {
    const report = await verifyRound(
      { seedHex, commit: "deadbeef", descriptor, publishedFinish: [2, 1, 3], publishedCheckpoints: [[2, 1, 3]] },
      okSim([2, 1, 3], [[2, 1, 3]]),
    );
    expect(report.commitOk).toBe(false);
    expect(report.verified).toBe(false);
  });

  it("flags a finish mismatch (tampered outcome)", async () => {
    const report = await verifyRound(
      { seedHex, commit, descriptor, publishedFinish: [1, 2, 3], publishedCheckpoints: [[1, 2, 3]] },
      okSim([3, 2, 1], [[3, 2, 1]]),
    );
    expect(report.commitOk).toBe(true);
    expect(report.finishOk).toBe(false);
    expect(report.verified).toBe(false);
  });

  it("rejects invalid seed hex", async () => {
    const report = await verifyRound(
      { seedHex: "xyz", commit, descriptor, publishedFinish: [], publishedCheckpoints: [] },
      okSim([], []),
    );
    expect(report.error).toMatch(/hex/);
  });

  it("surfaces a simulator error", async () => {
    const report = await verifyRound(
      { seedHex, commit, descriptor, publishedFinish: [], publishedCheckpoints: [] },
      () => ({ ok: false, error: "unknown track" }),
    );
    expect(report.error).toBe("unknown track");
    expect(report.commitOk).toBe(true);
  });
});
