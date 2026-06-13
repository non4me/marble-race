// Canvas-drawn black-and-white chess-pattern texture for the start-plaza
// flags. SP9 #137 (Vlad msg 1434 «поменяй сам флаг на шахматный, черно
// белые квадраты и форма квадратная»): the legacy brown triangular pennants
// at the drum level got moved down to the back corners of the widened
// start plaza and the flag itself became a square with a 4×4 chess pattern.
//
// 4×4 cells read as "chess board" at any practical viewing distance while
// staying coarse enough that anti-aliasing doesn't smear the squares into
// gray. The first cell (top-left in canvas coords, which corresponds to
// the flag's outboard-top after the plane is positioned on the pole) is
// BLACK by chess convention; squares alternate from there.
//
// Defensive against jsdom (used by vitest): if a 2D context is not
// available the texture falls back to a 50% gray flat fill so callers
// don't blow up at scene-build time.
import * as THREE from "three";

const FLAG_SIZE = 256;
const CELL_COUNT = 4;
const BLACK = "#0f1012";
const WHITE = "#ece7d5";

export function chessFlagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = FLAG_SIZE;
  canvas.height = FLAG_SIZE;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const cell = FLAG_SIZE / CELL_COUNT;
    for (let row = 0; row < CELL_COUNT; row++) {
      for (let col = 0; col < CELL_COUNT; col++) {
        ctx.fillStyle = (row + col) % 2 === 0 ? BLACK : WHITE;
        ctx.fillRect(col * cell, row * cell, cell, cell);
      }
    }
    // Thin dark border so the white squares at the flag edge don't bleed
    // into the gray sky when the flag waves out of the rim light.
    ctx.strokeStyle = "#1a1a1a";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, FLAG_SIZE - 2, FLAG_SIZE - 2);
  } else {
    const fallback = canvas.getContext("2d");
    if (fallback) {
      fallback.fillStyle = "#888888";
      fallback.fillRect(0, 0, FLAG_SIZE, FLAG_SIZE);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.magFilter = THREE.NearestFilter; // crisp square edges
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}
