// Canvas-drawn marble skins. flagTexture(id) returns the sphere skin: the
// national flag (flags.ts) wrapped onto the ball — colour and pattern read from
// any angle so a marble is recognizable even small or half-occluded — with the
// marble's number printed ON the ball billiard-style (two white discs at the
// equator), so as the ball rolls the number keeps coming into view. This
// replaced the old camera-facing Sprite badge: now the marbles actually spin
// (Race3D rolls them), so a baked-in number reads like a real billiard ball
// instead of floating above it.
//
// Drawing is defensive: if a 2D context isn't available (e.g. jsdom in tests),
// the texture falls back to a flat dominant-colour fill rather than throwing.
import * as THREE from "three";
import { flagFor, type FlagIdentity } from "./flags";

const FLAG_SIZE = 256;

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return { canvas, ctx: canvas.getContext("2d") };
}

function toTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// drawBands paints the flag's stripes. Horizontal flags split top→bottom so the
// natural up/down orientation maps to the sphere's poles; vertical flags split
// left→right so the bands wrap around the ball's equator.
function drawBands(ctx: CanvasRenderingContext2D, flag: FlagIdentity, size: number) {
  const n = flag.bands.length;
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = flag.bands[i];
    if (flag.orientation === "horizontal") {
      ctx.fillRect(0, Math.floor((i * size) / n), size, Math.ceil(size / n));
    } else {
      ctx.fillRect(Math.floor((i * size) / n), 0, Math.ceil(size / n), size);
    }
  }
}

// drawEmblem paints the national centre device over the bands (Japan's disc,
// Argentina's sun, Brazil's diamond + inner disc).
function drawEmblem(ctx: CanvasRenderingContext2D, flag: FlagIdentity, size: number) {
  const e = flag.emblem;
  if (!e) return;
  const cx = size / 2;
  const cy = size / 2;
  if (e.kind === "disc") {
    ctx.fillStyle = e.color;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.22, 0, Math.PI * 2);
    ctx.fill();
  } else if (e.kind === "sun") {
    const r = size * 0.14;
    ctx.fillStyle = e.color;
    // simple ray burst
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.lineTo(cx + Math.cos(a) * r * 1.7, cy + Math.sin(a) * r * 1.7);
      ctx.lineWidth = 3;
      ctx.strokeStyle = e.color;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  } else if (e.kind === "diamond-disc") {
    const d = size * 0.32;
    ctx.fillStyle = e.color; // yellow diamond
    ctx.beginPath();
    ctx.moveTo(cx, cy - d);
    ctx.lineTo(cx + d, cy);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx - d, cy);
    ctx.closePath();
    ctx.fill();
    if (e.accent) {
      ctx.fillStyle = e.accent; // blue inner disc
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.15, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// drawNumberDiscs prints the marble number onto the sphere skin billiard-style:
// a contrasting disc with a bold numeral, drawn at the equator (canvas v=0.5)
// at two antipodal longitudes (u≈0.25 and u≈0.75). Two spots mean the number is
// in view across most of the ball's roll instead of only one fixed face.
//
// ANISOTROPY FIX (Vlad msg 2165 — «номер на шаре отображается в растянутом
// овале»): SphereGeometry wraps `u` around the full circumference (2πR) but
// `v` only over the meridian (πR), so the skin is stretched 2:1 horizontally
// on the ball — a round canvas disc maps to a horizontal OVAL. (The equator
// has the least *latitudinal* distortion, but the 2:1 u/v aspect applies
// everywhere, including v=0.5.) We pre-compress the disc + digit by 0.5 in
// canvas-x (scale(0.5,1) about each spot centre) so it maps back to a true
// CIRCLE on the sphere.
//
// SP9 #79 Phase 5: disc + number colours are chosen against the marble's
// dominant hex so the number stays legible across the new 8-colour palette —
// in particular the white marble (#f2f2f2), where the legacy "white disc /
// black number" treatment would have made the disc disappear into the sphere.
// We compute a sRGB luminance from the dominant hex; light surfaces get a
// dark disc with a light number, dark/saturated surfaces keep the classic
// white disc with a dark number.
function discPalette(dominant: string): { disc: string; number: string } {
  const hex = dominant.startsWith("#") ? dominant.slice(1) : dominant;
  const full = hex.length === 3
    ? hex.split("").map((c) => c + c).join("")
    : hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  // BT.601 luma — cheap and matches how the eye reads the chip in the UI.
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luma > 0.7
    ? { disc: "#1a1a1a", number: "#ffffff" }
    : { disc: "#ffffff", number: "#0b0b0b" };
}

function drawNumberDiscs(
  ctx: CanvasRenderingContext2D,
  marbleId: number,
  size: number,
  dominant: string,
) {
  const cy = size * 0.5;
  const r = size * 0.11;
  const palette = discPalette(dominant);
  for (const u of [0.25, 0.75]) {
    const cx = size * u;
    // Compress the spot 0.5× in canvas-x so the sphere's 2:1 horizontal UV
    // stretch renders it as a circle (see header note). Disc + digit are drawn
    // at the local origin inside the scaled frame.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(0.5, 1);
    ctx.fillStyle = palette.disc;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.number;
    ctx.font = `bold ${Math.round(r * 1.25)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(marbleId), 0, r * 0.04);
    ctx.restore();
  }
}

// flagTexture returns the sphere skin for a marble id: flag bands + emblem with
// the number printed on top, billiard-style.
export function flagTexture(marbleId: number): THREE.CanvasTexture {
  const flag = flagFor(marbleId);
  const { canvas, ctx } = makeCanvas(FLAG_SIZE);
  if (ctx) {
    drawBands(ctx, flag, FLAG_SIZE);
    drawEmblem(ctx, flag, FLAG_SIZE);
    drawNumberDiscs(ctx, marbleId, FLAG_SIZE, flag.dominant);
  } else {
    // jsdom / no-2D fallback: flat dominant fill keeps identity colour at least.
    paintFallback(canvas, flag.dominant);
  }
  return toTexture(canvas);
}

// flagSwatch returns a small data-URL image of the marble rendered as a
// SPHERE — the flag bands + emblem clipped to a centred disc, with a radial
// highlight at the upper-left and a soft rim shadow so the swatch reads as a
// 3D ball rather than a flat plate. SP9 #108 (Vlad msg 1295 + annotated
// image): «цветовые плашки сделать в виде шара» — the bet chips and history
// chips that used to be flat rectangles now match the actual 3D marble on
// the field. Caller CSS still uses this as a `background-image: url(...)`,
// with border-radius:50% as belt-and-braces clipping.
// Returns "" when no 2D context is available (jsdom) so callers can fall
// back to a solid colour.
export function flagSwatch(marbleId: number, size = 32): string {
  const flag = flagFor(marbleId);
  const { canvas, ctx } = makeCanvas(size);
  if (!ctx) return "";
  const r = size / 2;
  // Clip everything inside a centred disc so the bands paint only on the
  // ball's silhouette. The canvas corners stay transparent — caller CSS can
  // sit the swatch on any background without a square bleed.
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r, 0, Math.PI * 2);
  ctx.clip();
  drawBands(ctx, flag, size);
  drawEmblem(ctx, flag, size);
  // Sphere lighting illusion: a soft white highlight from the upper-left
  // (smaller x/y in canvas coords) blending out to a gentle rim shadow at
  // the lower-right. Multiply-style isn't supported uniformly across the
  // browsers we care about, so this is plain source-over with low alpha —
  // visible enough to read as 3D, weak enough not to overpower the flag
  // colours.
  const grad = ctx.createRadialGradient(r * 0.65, r * 0.55, r * 0.08, r, r, r);
  grad.addColorStop(0, "rgba(255, 255, 255, 0.55)");
  grad.addColorStop(0.5, "rgba(255, 255, 255, 0)");
  grad.addColorStop(1, "rgba(0, 0, 0, 0.32)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();
  return canvas.toDataURL();
}

function paintFallback(canvas: HTMLCanvasElement, color: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}
