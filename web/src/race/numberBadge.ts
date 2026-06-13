// Always-camera-facing number badge sprite for marbles. SP9 #63 (Vlad msg
// 1113 — «номер на шарах нужно сделать так что бы номер было видно при
// любом ракурсе»): a baked-in billiard-style number on the flag texture
// (flagTexture.ts) rolls in and out of view as the ball spins, which reads
// well in motion but can leave the digit hidden when a marble is parked
// with its painted hemisphere facing away from the camera. The billboard
// sprite below sits at the marble centre and faces the camera every
// frame, so the number is always legible regardless of orientation —
// while the painted-on number stays in place for the rolling-billiard
// look.
//
// Visibility-at-any-angle is enforced with depthTest=false: the sprite
// always wins the depth comparison against the marble's own sphere
// (otherwise it would be buried inside the ball). The renderOrder bump
// keeps badges as a deterministic late-draw layer so they don't z-fight
// against one another in the rare frame where two marbles overlap on
// screen.
//
// SP9 #65 (Vlad msg 1125 — «шары сильно засвечены сейчас»): the first
// shipped revision sized the badge to ~80% of the ball's silhouette and
// the bright white disc plus the UnrealBloom pass (threshold 0.72) turned
// every parked marble into a glowing white pill — the flag colour was no
// longer visible. The reference is the real billiard "spot": ~32% of the
// ball diameter, i.e. ~0.64×radius. We use 0.7×radius to preserve
// digit legibility (the canvas resolves at 128px, glyph ~52% of canvas)
// while leaving the majority of the marble's painted surface exposed.
//
// Drawing is defensive (jsdom in tests has no 2D context): if the canvas
// API isn't available the badge falls back to a flat white square, which
// is invisible against the ball but never throws.

import * as THREE from "three";

const BADGE_SIZE = 128;

// makeBadgeCanvas renders a BLACK disc with a WHITE digit (SP9 #67
// inversion, Vlad msg 1134). Returns null when the 2D context is
// unavailable so callers can short-circuit to a flat texture.
function makeBadgeCanvas(id: number): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = BADGE_SIZE;
  canvas.height = BADGE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const cx = BADGE_SIZE / 2;
  const cy = BADGE_SIZE / 2;
  const r = BADGE_SIZE * 0.4;

  // BLACK disc + WHITE digit (SP9 #67, Vlad msg 1134 — «сделай кругляшок с
  // цифрой в центре шара черным а цифру белой»). Inverted from the earlier
  // billiard-spot look so the badge no longer reads as a bright element on
  // the bloomed marble — the dark disc sits BELOW the UnrealBloom threshold
  // (0.72) entirely and acts as a punched-through hole on the painted face,
  // with the white digit as the only bright pixels. Far less halo, badge
  // becomes a clean negative-space label instead of a glowing tag.
  ctx.fillStyle = "rgba(8,8,8,0.92)";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  // Faint cool-grey rim so the disc doesn't melt into a marble with very
  // dark base colour (e.g. the black/yellow Germany flag), without itself
  // bleeding past the bloom threshold.
  ctx.strokeStyle = "rgba(200,210,220,0.55)";
  ctx.lineWidth = BADGE_SIZE * 0.025;
  ctx.stroke();

  // Bold digit, white.
  const txt = String(id);
  const fontSize = txt.length > 1 ? BADGE_SIZE * 0.42 : BADGE_SIZE * 0.52;
  ctx.fillStyle = "#f4f4f4";
  ctx.font = `bold ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Small vertical nudge — most sans fonts render digits slightly above
  // the baseline midpoint, so visually centring needs +2% to look right.
  ctx.fillText(txt, cx, cy + BADGE_SIZE * 0.02);

  return canvas;
}

// makeNumberBadge returns a Sprite ready to add as a child of a marble
// mesh. The sprite tracks the marble's world position through the THREE
// scene graph; the always-face-camera behaviour is automatic for Sprites.
export function makeNumberBadge(id: number, marbleRadius: number): THREE.Sprite {
  const canvas = makeBadgeCanvas(id);
  const material = new THREE.SpriteMaterial({
    map: canvas ? new THREE.CanvasTexture(canvas) : null,
    // Win the depth test unconditionally so the badge is never buried
    // inside its own sphere. Adjacent badges layer in renderOrder.
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
  if (material.map) {
    material.map.colorSpace = THREE.SRGBColorSpace;
    material.map.anisotropy = 4;
  }
  const sprite = new THREE.Sprite(material);
  // Diameter ≈ 60% of the ball's apparent silhouette. Vlad msg 2315 DOUBLED
  // the badge from the earlier 0.7×radius (SP9 #65 billiard-"spot" size) to
  // 1.4×radius for legibility at the finale-camera distance; msg 2318
  // («уменьши размер метки на 15%») then trimmed that by 15% → 1.19×radius.
  // The disc stays dark (below the UnrealBloom threshold), so only the white
  // digit glows — still well inside the silhouette (1.19r < 2r diameter), no
  // return of the SP9 #65 bloomed-white-pill issue.
  const diameter = marbleRadius * 1.19;
  sprite.scale.set(diameter, diameter, 1);
  // Bump past the default 0 so all marbles render before any badge —
  // avoids a badge being painted over by a later-drawn marble sphere.
  sprite.renderOrder = 10;
  return sprite;
}
