import { describe, expect, it } from "vitest";
import { parseLiveEvent } from "./connection";

describe("parseLiveEvent", () => {
  it("parses a well-formed state event", () => {
    const ev = parseLiveEvent(
      '{"type":"state","round_id":"r1","state":"BETTING_OPEN","commit":"abc"}',
    );
    expect(ev).toEqual({
      type: "state",
      round_id: "r1",
      state: "BETTING_OPEN",
      commit: "abc",
      seed: undefined,
    });
  });

  it("surfaces the revealed seed on SETTLED", () => {
    const ev = parseLiveEvent('{"type":"state","round_id":"r1","state":"SETTLED","seed":"deadbeef"}');
    expect(ev?.state).toBe("SETTLED");
    expect(ev?.seed).toBe("deadbeef");
  });

  it("rejects malformed JSON", () => {
    expect(parseLiveEvent("not json")).toBeNull();
  });

  it("rejects an unknown state", () => {
    expect(parseLiveEvent('{"type":"state","state":"PARTYING"}')).toBeNull();
  });

  it("rejects a non-state event type", () => {
    expect(parseLiveEvent('{"type":"chat","state":"RACING"}')).toBeNull();
  });
});
