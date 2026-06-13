import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { makeNumberBadge } from "./numberBadge";

// numberBadge runs in jsdom which provides document.createElement but no 2D
// context — the helper falls back to a null-map sprite in that case. These
// tests therefore assert ONLY the sprite-side guarantees: type, scale, render
// order, and the depth-state flags that make the badge visible at any angle.
// Canvas rendering is exercised in the browser (verified per SP9 #63 spec).

describe("makeNumberBadge", () => {
  it("returns a Sprite sized to fit inside the marble silhouette", () => {
    const r = 0.4;
    const sprite = makeNumberBadge(1, r);
    expect(sprite).toBeInstanceOf(THREE.Sprite);
    // Vlad msg 2315 doubled the badge to 1.4×radius, then msg 2318 («уменьши
    // размер метки на 15%») trimmed it 15% → 1.19×radius for legibility at the
    // finale-camera distance. Still strictly inside the silhouette since the
    // ball diameter is 2×radius (1.19r < 2r).
    expect(sprite.scale.x).toBeCloseTo(r * 1.19);
    expect(sprite.scale.y).toBeCloseTo(r * 1.19);
    expect(sprite.scale.x).toBeLessThan(r * 2);
  });

  it("disables depth test/write and bumps render order so the badge is visible from any angle", () => {
    const sprite = makeNumberBadge(7, 0.4);
    const mat = sprite.material as THREE.SpriteMaterial;
    // The two guarantees that make "visible at any angle" hold: the badge
    // wins the depth compare against its own sphere (depthTest=false), and
    // it doesn't poison the depth buffer for later sprites (depthWrite=false).
    expect(mat.depthTest).toBe(false);
    expect(mat.depthWrite).toBe(false);
    expect(mat.transparent).toBe(true);
    // Render order >0 so all marbles draw before any badge — no badge can be
    // painted over by a later-drawn marble sphere.
    expect(sprite.renderOrder).toBeGreaterThan(0);
  });

  it("scales the badge linearly with marble radius", () => {
    const a = makeNumberBadge(1, 0.3);
    const b = makeNumberBadge(1, 0.6);
    expect(b.scale.x).toBeCloseTo(a.scale.x * 2);
  });
});
