import { afterEach, describe, expect, it, vi } from "vitest";
import { resetWebglProbeForTests, webglAvailable } from "./webgl";

describe("webglAvailable", () => {
  afterEach(() => {
    resetWebglProbeForTests();
    vi.restoreAllMocks();
  });

  it("returns false when getContext yields no context (HW accel off / VM)", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(webglAvailable()).toBe(false);
  });

  it("returns true when a webgl context is available", () => {
    // jsdom has no real WebGL; fake a non-null context so we exercise the true path.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
    expect(webglAvailable()).toBe(true);
  });

  it("never throws even if getContext itself throws", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
      throw new Error("context creation failed");
    });
    expect(() => webglAvailable()).not.toThrow();
    expect(webglAvailable()).toBe(false);
  });

  it("caches the first result (probe runs once)", () => {
    const spy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({} as never);
    webglAvailable();
    webglAvailable();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
