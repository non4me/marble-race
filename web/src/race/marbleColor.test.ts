import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { MARBLE_LIGHTNESS, MARBLE_SATURATION, marbleColor, marbleHue } from "./marbleColor";
import { flagDominant } from "./flags";

describe("marbleHue", () => {
  it("spreads hues evenly across the wheel and is stable per id", () => {
    expect(marbleHue(1, 8)).toBe(0);
    expect(marbleHue(2, 8)).toBe(45);
    expect(marbleHue(5, 8)).toBe(180);
  });

  it("returns 0 when total is non-positive (no divide by zero)", () => {
    expect(marbleHue(1, 0)).toBe(0);
  });
});

describe("marbleColor", () => {
  it("is the marble's flag dominant colour (so 2D/board match the 3D flags)", () => {
    expect(marbleColor(1, 8)).toBe(flagDominant(1));
    expect(marbleColor(4, 8)).toBe(flagDominant(4));
  });

  it("returns a hex three.js can parse — never the silent-white fallback", () => {
    for (const id of [1, 2, 5, 7]) {
      const c = new THREE.Color();
      c.setStyle(marbleColor(id, 8)); // hex form parses cleanly
      expect(c.getHexString()).toBe(marbleColor(id, 8).slice(1).toLowerCase());
    }
  });
});

describe("3D spread-hue effects", () => {
  // The lottery-drum glow and similar effects still build colours numerically
  // via setHSL. Regression guard: setHSL(sRGB) must yield the same colour as the
  // comma-form hsl() string and never the white fallback the space form caused.
  it("setHSL(sRGB) matches the comma-form hsl() string, never white", () => {
    for (const id of [1, 2, 5, 7]) {
      const viaHsl = new THREE.Color().setHSL(
        marbleHue(id, 8) / 360,
        MARBLE_SATURATION,
        MARBLE_LIGHTNESS,
        THREE.SRGBColorSpace,
      );
      const viaCss = new THREE.Color();
      viaCss.setStyle(`hsl(${marbleHue(id, 8)}, 70%, 55%)`); // comma form parses
      expect(viaHsl.getHexString()).toBe(viaCss.getHexString());
      expect(viaHsl.getHexString()).not.toBe("ffffff");
    }
  });
});
