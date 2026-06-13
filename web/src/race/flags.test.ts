import { describe, expect, it } from "vitest";
import { FLAGS, flagDominant, flagFor, flagLabel } from "./flags";

// SP9 #79 Phase 5 — identities are now Vlad's 8-colour palette (msg 1194):
// 1 Чёрный, 2 Белый, 3 Розовый, 4 Оранжевый, 5 Зелёный, 6 Красный, 7 Синий,
// 8 Фиолетовый. The structural shape (8 identities, hex dominant, ≥1 band,
// pairwise-distinct colours, 1-based id with wrap) is preserved so every
// downstream renderer keeps working unchanged.
describe("marble identities", () => {
  it("ships 8 identities, first is Чёрный (Vlad's palette msg 1194)", () => {
    expect(FLAGS).toHaveLength(8);
    expect(FLAGS[0].name).toBe("Чёрный");
  });

  it("gives every identity a valid hex dominant and at least one band", () => {
    for (const f of FLAGS) {
      expect(f.dominant).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(f.bands.length).toBeGreaterThan(0);
      for (const b of f.bands) expect(b).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it("keeps dominant colours distinct so chips stay tellable apart", () => {
    const uniq = new Set(FLAGS.map((f) => f.dominant.toUpperCase()));
    expect(uniq.size).toBe(FLAGS.length);
  });

  it("is single-band per id (Phase 5 solid colour scheme — no patterns)", () => {
    for (const f of FLAGS) {
      expect(f.bands).toHaveLength(1);
      expect(f.bands[0]).toBe(f.dominant);
      expect(f.emblem).toBeUndefined();
    }
  });
});

describe("flagFor", () => {
  it("is 1-based: marble_1 is the first identity", () => {
    expect(flagFor(1)).toBe(FLAGS[0]);
    expect(flagFor(8)).toBe(FLAGS[7]);
  });

  it("wraps ids beyond the table instead of going out of bounds", () => {
    expect(flagFor(9)).toBe(FLAGS[0]);
    expect(flagFor(16)).toBe(FLAGS[7]);
  });
});

describe("flagDominant / flagLabel", () => {
  it("expose the identity's colour and Cyrillic colour name", () => {
    expect(flagDominant(1)).toBe("#1a1a1a"); // Чёрный
    expect(flagDominant(6)).toBe("#e63946"); // Красный
    expect(flagLabel(1)).toBe("Чёрный");
    expect(flagLabel(4)).toBe("Оранжевый");
    expect(flagLabel(8)).toBe("Фиолетовый");
  });
});
