import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { flagSwatch, flagTexture } from "./flagTexture";
import { FLAGS } from "./flags";

// jsdom has no real 2D canvas, so we can't assert pixels — but the skin builder
// must never throw and must return an sRGB THREE texture for every marble id
// (including the wrap past the identity table). This guards the Race3D wiring
// and the defensive no-2D-context fallback.
describe("flagTexture", () => {
  it("returns sRGB CanvasTextures for every identity and wraps past the table", () => {
    for (let id = 1; id <= FLAGS.length + 2; id++) {
      const skin = flagTexture(id);
      expect(skin).toBeInstanceOf(THREE.CanvasTexture);
      expect(skin.colorSpace).toBe(THREE.SRGBColorSpace);
    }
  });
});

// flagSwatch backs the standings panel chip so it shows the same flag as the
// 3D ball. jsdom returns no 2D context, so it must return "" (the panel then
// falls back to a solid colour) and never throw, for every id incl. the wrap.
describe("flagSwatch", () => {
  it("returns a string (data URL or empty fallback) for every identity, never throws", () => {
    for (let id = 1; id <= FLAGS.length + 2; id++) {
      const url = flagSwatch(id);
      expect(typeof url).toBe("string");
      // Real canvas → a data URL; jsdom no-ctx → "". Both are valid.
      if (url) expect(url.startsWith("data:image/")).toBe(true);
    }
  });
});
