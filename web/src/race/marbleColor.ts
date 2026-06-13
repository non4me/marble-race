// Shared marble identity colour. marbleColor is the single colour every flat
// render path (2D lane canvas, board legend, bet-slip dots) shows for a marble;
// it now resolves to the marble's national-flag dominant colour (flags.ts) so
// those surfaces agree with the flag-textured 3D balls. The 3D renderer draws
// the full flag via flagTexture.ts and tints emissive with the same dominant.
import { flagDominant } from "./flags";

// MARBLE_SATURATION / MARBLE_LIGHTNESS / marbleHue remain for generic
// spread-hue effects (e.g. the lottery-drum glow) that want an evenly-spread
// hue rather than a flag colour. Identity colour itself comes from flags.ts.
export const MARBLE_SATURATION = 0.7;
export const MARBLE_LIGHTNESS = 0.55;

// marbleHue maps a 1-based marble id to a stable, evenly-spread hue in degrees
// [0,360). No longer the identity colour (that's the flag dominant) — kept for
// generic spread-hue effects.
export function marbleHue(marbleId: number, total: number): number {
  return total > 0 ? ((marbleId - 1) * 360) / total : 0;
}

// marbleColor returns the identity colour for the 2D canvas and board. The
// legacy (id, total) signature is preserved so callers are unchanged; total is
// ignored now that the colour is the flag dominant, not a hue slice. The hex it
// returns parses in both CSS and three.js Color.setStyle (unlike the old
// space-form hsl() string, which three.js silently rendered white).
export function marbleColor(marbleId: number, _total?: number): string {
  return flagDominant(marbleId);
}

export function marbleLabel(marbleId: number): string {
  return `marble_${marbleId}`;
}
