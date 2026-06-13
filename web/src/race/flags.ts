// Marble identity table — the single source of truth for what each marble "is".
// Every render path keys off this: the 2D canvas dot, board legend, and bet/
// history chips use the dominant colour (via marbleColor); the 3D renderer
// paints the solid colour onto the sphere texture (flagTexture.ts) with the
// marble's number printed billiard-style on top.
//
// SP9 #79 Phase 5 (Vlad msg 1194, 2026-05-24): "Поменяй цвета шаров. Сделай
// их одноцветным по следующей схеме. Черный, Белый, Розовый, Оранжевый,
// Зелёный, Красный, Синий, Фиолетовый." Each marble id maps to ONE specific
// colour — no more national flag patterns. The table keeps its old
// `FlagIdentity` shape (single-element `bands`, no emblem) so all existing
// renderers continue to work unchanged: `drawBands` paints a flat fill, the
// emblem path is a no-op, and `dominant` is the same colour. The "Flag"
// vocabulary in this file persists for the historical reason that
// `flagTexture` / `flagSwatch` / `flagDominant` / `flagLabel` are stable
// public exports consumed across BetSlip, MarketsPanel, HistoryScreen,
// Standings and Race3D — renaming the symbols would be a churn-heavy edit
// with zero behavioural payoff.
//
// Marbles are 1-based (marble_1..marble_N); the table is indexed id-1 and
// wraps if a race ever has more marbles than identities.

export type FlagOrientation = "horizontal" | "vertical";

export interface FlagEmblem {
  kind: "disc" | "sun" | "diamond-disc";
  color: string;
  accent?: string;
}

export interface FlagIdentity {
  name: string; // colour name shown next to the chip, e.g. "Чёрный"
  code: string; // 2-letter code for compact labels
  orientation: FlagOrientation;
  bands: string[]; // single colour per Phase 5 — kept as array so `drawBands` runs unchanged
  dominant: string; // identity colour; same as bands[0]
  emblem?: FlagEmblem; // never set in Phase 5
}

// FLAGS — Vlad's 2026-05-24 palette, indexed by id 1..8. Names are Cyrillic
// so the bet/history UI matches the language Vlad uses in chat. Hex values
// are tuned to be tellable apart at small chip sizes (the canvas dot is ~24px
// in panels) AND legible against the dark UI background — i.e. saturated mid-
// tones rather than washed pastels.
export const FLAGS: FlagIdentity[] = [
  { name: "Чёрный",     code: "BK", orientation: "horizontal", bands: ["#1a1a1a"], dominant: "#1a1a1a" },
  { name: "Белый",      code: "WH", orientation: "horizontal", bands: ["#f2f2f2"], dominant: "#f2f2f2" },
  { name: "Розовый",    code: "PK", orientation: "horizontal", bands: ["#ff5ec8"], dominant: "#ff5ec8" },
  { name: "Оранжевый",  code: "OR", orientation: "horizontal", bands: ["#ff8a2a"], dominant: "#ff8a2a" },
  { name: "Зелёный",    code: "GR", orientation: "horizontal", bands: ["#2ecc71"], dominant: "#2ecc71" },
  { name: "Красный",    code: "RD", orientation: "horizontal", bands: ["#e63946"], dominant: "#e63946" },
  { name: "Синий",      code: "BL", orientation: "horizontal", bands: ["#2b7cff"], dominant: "#2b7cff" },
  { name: "Фиолетовый", code: "PR", orientation: "horizontal", bands: ["#9b30ff"], dominant: "#9b30ff" },
];

// flagFor returns the identity for a 1-based marble id, wrapping if id exceeds
// the table so the renderer never indexes out of bounds.
export function flagFor(marbleId: number): FlagIdentity {
  const idx = ((marbleId - 1) % FLAGS.length + FLAGS.length) % FLAGS.length;
  return FLAGS[idx];
}

// flagDominant is the hex colour standing in for a marble across the 2D
// canvas, the board legend, and the 3D emissive tint.
export function flagDominant(marbleId: number): string {
  return flagFor(marbleId).dominant;
}

// flagLabel is the human name shown next to a marble, e.g. "Чёрный".
export function flagLabel(marbleId: number): string {
  return flagFor(marbleId).name;
}
