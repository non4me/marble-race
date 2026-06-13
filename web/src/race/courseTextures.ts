// SP9 #114 (Vlad msg 1326, 2026-05-24 «стилизация под дорожку перед средневековым
// замком»), #118 (msg 1335), #124 + #125 (msg 1348, 2026-05-25): procedural
// CanvasTextures for the medieval-castle visual pass.
//
//   1. stoneTileTexture()       — irregular sandstone-block flooring with
//                                  darker mortar lines. Painted onto the
//                                  track floor boxes (boxes whose Y-axis
//                                  half-extent is the smallest).
//   2. ruinedWallIvyTexture()   — weathered gray block wall with cracks,
//                                  missing-stone chips, and dark-green ivy
//                                  creepers. Pre-#123 was mapped onto the
//                                  capsule rails; #123 swaps the capsule
//                                  geometry for explicit fence/bench meshes
//                                  (built in Race3D.tsx), and this texture
//                                  now drives the ivy-fence plank surface.
//   3. hedgeTexture()           — densely packed boxwood foliage with
//                                  trimmed silhouette. Painted onto the
//                                  track SIDE-WALL boxes (boxes whose
//                                  X-axis half-extent is the smallest — see
//                                  segment.go addFloorOver: floor box has
//                                  Half.Y tiny, wall box has Half.X tiny).
//                                  Geometry stays — Vlad #124 «достаточно
//                                  поменять текстуру». Replaces the pre-
//                                  #124 stone tile that made the walls read
//                                  as more brick than greenery.
//   4. grassLawnTexture()       — short-cropped lawn grass with a darker
//                                  edge tone for irregular blades. Painted
//                                  onto the dispense-area ground plane
//                                  added in drumScene → BettingLawn so the
//                                  «зеленная лужайка» Vlad arrowed in msg
//                                  1348's screenshot actually reads as
//                                  ground rather than void.
//
// Both generators draw onto a 2D canvas; the caller wraps the result in
// THREE.CanvasTexture and is responsible for disposal. Layouts are
// deterministic (Math.random replaced with seeded PRNG) so the look stays
// stable across re-renders — important since a flicker between two random
// arrangements per frame would be obvious to the eye.
//
// Statue meshes themselves are 3D geometry, not a texture — see
// buildStoneStatue() in Race3D.tsx. The pre-#117 plywoodStatueTexture()
// (flat sprite cut-out) is gone with its consumer.

import * as THREE from "three";

// ── Small seeded PRNG (mulberry32) ─────────────────────────────────────────
// We need deterministic stone/grain layouts but Math.random varies per call.
// A seeded RNG gives the same look every page load and keeps generator output
// reproducible if we ever golden-test the texture bytes.
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Stone tile (track surface) ─────────────────────────────────────────────
//
// SP9 #149 (Vlad msg 1597, 2026-05-27 «булыжная или плиточная мостовая,
// элегантное что-нибудь как в замке короля»): polished chess-marble
// checkerboard. Same identifier and signature as the pre-#149 sandstone
// brick generator so every consumer (track floor, horn trapezoid, finale
// podium) picks up the new look without a per-call change.
//
// Composition (back-to-front):
//   1. Dark grout base — drawn first, peeks through the 1px gap between
//      tiles so the eye reads inlaid stone, not painted-on lines.
//   2. 4×4 alternating ivory + onyx square tiles (classic kings-hall
//      chequer). Even-sum cells = ivory marble; odd-sum = polished onyx.
//   3. Per-tile marble veining — three or four wandering hair-strokes in
//      a slightly off-base hue to read as natural stone grain rather than
//      flat paint.
//   4. Per-tile sheen — a soft diagonal highlight band suggesting polished
//      surface catching the hall light.
//
// 4×4 grid (not 8×8) so each tile reads as a substantial paving stone
// once mapped across the track width. The repeat ratio set by the
// renderer (tex.repeat ≈ half-extent / 3) gives roughly one full
// checkerboard per 3 world units along the track — about one tile per
// marble diameter, the same scale Vlad approved for the sandstone pass.
export function stoneTileTexture(): THREE.CanvasTexture {
  const SIZE = 512;
  const cv = document.createElement("canvas");
  cv.width = cv.height = SIZE;
  const ctx = cv.getContext("2d")!;
  const rand = mulberry32(0x5701e5);

  const GRID = 4;
  const TILE = SIZE / GRID;
  const GROUT = 2; // px grout gap on each side of a tile

  // 1. Dark warm-gray grout base.
  ctx.fillStyle = "#2b251f";
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Per-tile palette — ivory marble vs onyx, with subtle hue jitter so no two
  // tiles are exactly identical (real stone never is).
  const IVORY: [number, number, number] = [0xe7, 0xdf, 0xcc];
  const ONYX: [number, number, number] = [0x24, 0x22, 0x22];

  for (let r = 0; r < GRID; r++) {
    for (let c = 0; c < GRID; c++) {
      const x0 = c * TILE + GROUT;
      const y0 = r * TILE + GROUT;
      const w = TILE - 2 * GROUT;
      const h = TILE - 2 * GROUT;
      const isIvory = (r + c) % 2 === 0;
      const base = isIvory ? IVORY : ONYX;
      // Slight per-tile shade jitter — ±6 on each channel keeps the tiles
      // recognisably the same stone family but kills any "computer-perfect"
      // sameness.
      const jr = base[0] + Math.floor((rand() - 0.5) * 12);
      const jg = base[1] + Math.floor((rand() - 0.5) * 12);
      const jb = base[2] + Math.floor((rand() - 0.5) * 12);
      ctx.fillStyle = `rgb(${clamp8(jr)},${clamp8(jg)},${clamp8(jb)})`;
      ctx.fillRect(x0, y0, w, h);

      // 3. Veining — 3..5 hair-thin curves per tile, lighter than the base
      // for onyx, darker than the base for ivory. Each vein is a series of
      // jittered straight segments; line cap=round so the strokes look
      // continuous, not pixelated.
      const veinCount = 3 + Math.floor(rand() * 3);
      ctx.lineWidth = 0.7;
      ctx.lineCap = "round";
      for (let v = 0; v < veinCount; v++) {
        const shift = isIvory ? -22 : +34; // ivory veins darker; onyx veins lighter
        const vr = clamp8(jr + shift + Math.floor((rand() - 0.5) * 12));
        const vg = clamp8(jg + shift + Math.floor((rand() - 0.5) * 12));
        const vb = clamp8(jb + shift + Math.floor((rand() - 0.5) * 12));
        ctx.strokeStyle = `rgba(${vr},${vg},${vb},${0.45 + rand() * 0.3})`;
        let vx = x0 + rand() * w;
        let vy = y0 + rand() * h;
        const segs = 5 + Math.floor(rand() * 6);
        ctx.beginPath();
        ctx.moveTo(vx, vy);
        // Angle drifts slightly each step so the vein "wanders" through
        // the tile rather than going dead straight.
        let angle = rand() * Math.PI * 2;
        for (let s = 0; s < segs; s++) {
          angle += (rand() - 0.5) * 0.9;
          const step = 6 + rand() * 12;
          vx += Math.cos(angle) * step;
          vy += Math.sin(angle) * step;
          ctx.lineTo(vx, vy);
        }
        ctx.stroke();
      }

      // 4. Polished sheen — a soft diagonal highlight in the upper-left of
      // every tile, painted with a translucent gradient. Two passes give a
      // slightly metallic look on the onyx and a milky shine on the ivory.
      const grad = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h);
      grad.addColorStop(0, isIvory ? "rgba(255,252,240,0.18)" : "rgba(255,250,236,0.10)");
      grad.addColorStop(0.45, "rgba(255,255,255,0)");
      grad.addColorStop(1, isIvory ? "rgba(58,46,28,0.08)" : "rgba(0,0,0,0.18)");
      ctx.fillStyle = grad;
      ctx.fillRect(x0, y0, w, h);
    }
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  // Anisotropy = 8 keeps the chequer crisp at glancing angles down the chute.
  tex.anisotropy = 8;
  return tex;
}

// clamp8 keeps a single colour channel in [0, 255] after additive jitter so
// the canvas paint code doesn't blow out into garbage values.
function clamp8(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

// ── Stair texture (horn fragment) ──────────────────────────────────────────
//
// SP9 #150 (Vlad msg 1601, 2026-05-27 «текстуры в начале и всего остального
// трека различаются. Давай в начале для сужающегося фрагмента сделаем
// текстуру в виде ступенек»): a stepped stone-stair pattern painted onto
// the trapezoid horn floor only, so the narrowing fragment reads as a grand
// descending staircase into the chess-marble hall below. Built procedurally
// instead of using an asset so it tiles seamlessly and inherits the palette
// of the surrounding stone.
//
// Composition (back-to-front, top to bottom along V):
//   1. Dark mortar base — peeks through the riser shadow.
//   2. 8 horizontal stone steps along V, each step taking up a band of
//      H/8 ≈ 64 px. Each step has a TREAD (the lit upper surface) drawn
//      slightly brighter than the band beneath it, and a RISER (the shaded
//      vertical face) drawn as a thinner darker strip directly below the
//      tread → a strong horizontal banding that reads as steps even from
//      a steep camera angle.
//   3. Subtle per-step grain — a handful of darker speckles on each tread
//      to suggest weathered marble.
//   4. A faint highlight on the front edge of each tread (the nose) so the
//      step lip reads crisp.
//
// V-axis convention: in the renderer the horn trapezoid is laid out with
// shape-Y running along the segment direction (back = -halfLen, front =
// +halfLen). Repeats along shape-Y are set so that ~8 steps appear across
// the full horn length — one step per ~2.5 world units, which lines up with
// the chess-marble tile scale on the rest of the track.
export function stairTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const rand = mulberry32(0x5a17e2);

  // 1. Mortar / shadow base.
  ctx.fillStyle = "#1d1814";
  ctx.fillRect(0, 0, W, H);

  // 2. Eight steps along V. Each step: TREAD band on top + RISER band below.
  const STEPS = 8;
  const stepH = H / STEPS;
  for (let i = 0; i < STEPS; i++) {
    const y = i * stepH;
    // Tread: warm cream marble, slightly darker the further back we go so
    // perspective is already painted into the texture (the "depth" cue still
    // applies once the trapezoid stretches V along the slope).
    const shade = 0xc0 - i * 4; // 0xc0..0xa0
    const treadR = shade + Math.floor(rand() * 8);
    const treadG = shade - 4 + Math.floor(rand() * 6);
    const treadB = shade - 16 + Math.floor(rand() * 6);
    ctx.fillStyle = `rgb(${treadR},${treadG},${treadB})`;
    ctx.fillRect(0, y, W, stepH * 0.78);

    // Riser: a thinner darker band below the tread, sitting in shadow. The
    // gap between the riser bottom and the next tread top is filled by the
    // base (mortar) — that thin dark line reads as the recessed joint
    // between treads.
    const riserR = Math.floor(treadR * 0.45);
    const riserG = Math.floor(treadG * 0.45);
    const riserB = Math.floor(treadB * 0.45);
    ctx.fillStyle = `rgb(${riserR},${riserG},${riserB})`;
    ctx.fillRect(0, y + stepH * 0.78, W, stepH * 0.18);

    // 3. Per-tread grain: 10-14 darker specks scattered across the tread.
    for (let s = 0; s < 12; s++) {
      const sx = rand() * W;
      const sy = y + rand() * stepH * 0.75;
      const sr = 0.5 + rand() * 1.2;
      ctx.fillStyle = `rgba(${treadR - 0x30},${treadG - 0x30},${treadB - 0x30},0.5)`;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. Tread-nose highlight: a 2-px crisp band at the front edge of the
    // tread (the bottom edge in V) so the step lip catches light.
    ctx.fillStyle = `rgba(255,248,224,0.42)`;
    ctx.fillRect(0, y + stepH * 0.78 - 2, W, 2);
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

// (SP9 #118: candyCaneTexture deleted — replaced by ruinedWallIvyTexture below.
//  SP9 #117: plywoodStatueTexture + StatueKind deleted — replaced by 3D
//  buildStoneStatue() in Race3D.tsx, which carves the figures from primitives
//  and reuses the sandstone material already shared with the walkway.)

// ── Ruined-wall + ivy (capsule rail replacement) ───────────────────────────
//
// SP9 #118 (Vlad msg 1335, 2026-05-25 «поменяй бело-красные гондолы на
// стилизованы под разрушеные стены увитые плющом»): replace the candy-cane
// rails with a stylized ruined-wall texture overgrown with ivy. 256×512
// portrait canvas so V wraps the capsule circumference (running along the
// rail length when repeat=[N,1]).
//
// Composition (back-to-front):
//   1. Warm-gray weathered stone base (irregular blocks, narrow mortar, like
//      stoneTileTexture but darker and more eroded).
//   2. Scattered dark "missing-stone" chips + jagged cracks crawling down.
//   3. Several green ivy vines descending from the top, branching with leaf
//      clusters scattered along their length.
//
// All three layers use the seeded PRNG so the same vine pattern recurs on
// every reload — the rail look stays stable.
export function ruinedWallIvyTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const rand = mulberry32(0xb12a91);

  // 1. Weathered-stone base — warm desaturated gray, irregular block grid.
  ctx.fillStyle = "#48433c"; // dark mortar between blocks
  ctx.fillRect(0, 0, W, H);
  const COLS = 4;
  const ROWS = 12;
  const cellW = W / COLS;
  const cellH = H / ROWS;
  const MORTAR = 3;
  for (let r = 0; r < ROWS; r++) {
    const rowOffset = (r % 2) * (cellW / 2);
    for (let c = -1; c <= COLS; c++) {
      const jx = (rand() - 0.5) * 4;
      const jy = (rand() - 0.5) * 4;
      const x = c * cellW + rowOffset + MORTAR / 2 + jx;
      const y = r * cellH + MORTAR / 2 + jy;
      const w = cellW - MORTAR;
      const h = cellH - MORTAR;
      const tone = 0x62 + Math.floor(rand() * 0x28); // 0x62..0x8a
      ctx.fillStyle = `rgb(${tone},${tone - 4},${tone - 10})`;
      ctx.fillRect(x, y, w, h);
      // weathered surface speckles
      for (let s = 0; s < 4; s++) {
        ctx.fillStyle = `rgba(34,30,26,${0.2 + rand() * 0.3})`;
        ctx.beginPath();
        ctx.arc(x + rand() * w, y + rand() * h, 0.5 + rand() * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 2. Jagged cracks — short dark zig-zag lines.
  ctx.strokeStyle = "rgba(20,18,16,0.75)";
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 9; i++) {
    let x = rand() * W;
    let y = rand() * H;
    ctx.beginPath();
    ctx.moveTo(x, y);
    const steps = 6 + Math.floor(rand() * 6);
    for (let s = 0; s < steps; s++) {
      x += (rand() - 0.5) * 28;
      y += 6 + rand() * 16;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // Missing-stone chips — dark patches where a block crumbled.
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = "rgba(24,20,17,0.88)";
    ctx.beginPath();
    ctx.arc(rand() * W, rand() * H, 4 + rand() * 9, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Ivy vines — several green creepers descend from the top with leaf
  // clusters scattered along their length. Each vine is a stroked path; leaves
  // are filled ellipses in slightly varying greens.
  const VINE_COUNT = 5;
  for (let v = 0; v < VINE_COUNT; v++) {
    let x = (v + 0.5) * (W / VINE_COUNT) + (rand() - 0.5) * 30;
    let y = -10; // start slightly above the top so the vine enters mid-stride
    ctx.strokeStyle = `rgba(40,${60 + Math.floor(rand() * 25)},35,0.9)`;
    ctx.lineWidth = 1.6 + rand() * 0.7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    while (y < H + 10) {
      x += (rand() - 0.5) * 22;
      // wrap x so the vine stays inside the texture (the capsule wraps V too,
      // so an edge-crossing vine creates a visible seam).
      if (x < 8) x = 8;
      if (x > W - 8) x = W - 8;
      y += 10 + rand() * 22;
      ctx.lineTo(x, y);
      // Leaf cluster at this node (about half the time)
      if (rand() < 0.6) {
        const leaves = 3 + Math.floor(rand() * 4);
        for (let l = 0; l < leaves; l++) {
          const lx = x + (rand() - 0.5) * 18;
          const ly = y + (rand() - 0.5) * 14;
          const lr = 2 + rand() * 3.5;
          const shade = 55 + Math.floor(rand() * 35); // green channel jitter
          ctx.fillStyle = `rgba(28,${shade},24,0.92)`;
          ctx.beginPath();
          ctx.ellipse(lx, ly, lr * 1.4, lr * 0.75, rand() * Math.PI, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

// ── Hedge — trimmed boxwood (side-wall replacement) ────────────────────────
//
// SP9 #124 (Vlad msg 1348, 2026-05-25 «Боковые ограждения (стены) - поменяй
// на подстриженные зеленые кусты такой же высоты, достаточно поменять
// текстуру»): paint the track SIDE-WALL boxes as a densely-clipped boxwood
// hedge. Geometry stays — only the texture changes — so the physics, the box
// half-extents, and the wall heights are all unchanged. Stone tile was the
// pre-#124 wall material; from the dispense camera the small mortared bricks
// read as "brick wall" more than "garden wall", which is what tripped Vlad.
//
// Composition: a dense field of small dark-green ellipses (leaf clusters)
// scattered randomly over a mid-green base, with a darker shadow band along
// the bottom to suggest depth under the canopy and a slightly lighter top
// band where the trim catches more light. The leaves use four green shades
// drawn back-to-front so the topmost layer sits crisp on the silhouette.
export function hedgeTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const rand = mulberry32(0x7e2dc1);

  // 1. Base mid-green fill — the inside of the hedge that peeks through.
  ctx.fillStyle = "#234d27";
  ctx.fillRect(0, 0, W, H);

  // 2. Subtle vertical shading — top trim catches light (lighter), bottom
  // sits in self-shadow (darker). A linear gradient at low alpha keeps the
  // tile seamless (Repeat wraps so we need top == bottom hue exactly; we
  // achieve that by darkening BOTH ends and leaving the centre brightest).
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "rgba(0,0,0,0.35)");
  grad.addColorStop(0.5, "rgba(255,255,255,0.06)");
  grad.addColorStop(1, "rgba(0,0,0,0.35)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 3. Leaf clusters — four passes, darkest first so brighter leaves sit on
  // top with crisp edges. Each pass is ~220 small ellipses jittered across
  // the tile. The total density (~880 leaves) is high enough that no base
  // colour shows through except in deliberately darker gaps.
  const palette: Array<[number, number, number]> = [
    [26, 56, 30], // deep shade
    [40, 80, 36], // mid shade
    [56, 104, 44], // canopy
    [78, 132, 58], // highlights
  ];
  for (const [r, g, b] of palette) {
    for (let i = 0; i < 220; i++) {
      const x = rand() * W;
      const y = rand() * H;
      const rr = 5 + rand() * 7;
      const alpha = 0.75 + rand() * 0.2;
      ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
      ctx.beginPath();
      ctx.ellipse(x, y, rr, rr * (0.55 + rand() * 0.3), rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 4. Very thin highlight specks on a fraction of leaves so the topmost
  // canopy looks sun-glinted instead of flat.
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = `rgba(190,230,140,${0.4 + rand() * 0.3})`;
    ctx.beginPath();
    ctx.arc(rand() * W, rand() * H, 0.8 + rand() * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

// ── Grass lawn — dispense-area ground (BettingLawn floor) ─────────────────
//
// SP9 #125 (Vlad msg 1348, 2026-05-25): the screenshot Vlad annotated with
// "зеленная лужайка" arrows pointed at the dark void beneath the dispense
// rails — there was no ground there at all, just the scene background
// showing through. Race3D.tsx mounts a BettingLawn plane spanning the
// dispense + start-of-track band and paints it with this grass texture so
// the area reads as a courtyard lawn the marbles roll over.
//
// Composition: a darker green base + a forest of short vertical strokes in
// varied greens to suggest individual blades. Three passes: shadow blades
// (lowest, darkest), main blades (mid green), tip-lit blades (brightest at
// tops). Each stroke is 4-9 px tall. ~3500 strokes across 512² keeps the
// canopy dense enough that, at the BO camera distance, the eye reads grass
// rather than noise. No flowers / clovers — Vlad said "лужайка" (lawn),
// not "поляна" (meadow).
export function grassLawnTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 512;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const rand = mulberry32(0xa3f180);

  // 1. Deep-green base
  ctx.fillStyle = "#1f4421";
  ctx.fillRect(0, 0, W, H);

  // 2. Three blade passes, darkest first.
  const passes: Array<{ count: number; color: string; minH: number; maxH: number }> = [
    { count: 1400, color: "rgba(24,52,24,0.85)", minH: 3, maxH: 6 },
    { count: 1400, color: "rgba(42,90,40,0.85)", minH: 4, maxH: 8 },
    { count: 700, color: "rgba(76,140,58,0.85)", minH: 5, maxH: 9 },
  ];
  for (const p of passes) {
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 0.9;
    for (let i = 0; i < p.count; i++) {
      const x = rand() * W;
      const y = rand() * H;
      const h = p.minH + rand() * (p.maxH - p.minH);
      const lean = (rand() - 0.5) * 1.2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + lean, y - h);
      ctx.stroke();
    }
  }

  // 3. A handful of brighter tip dots so the canopy catches a little glint.
  for (let i = 0; i < 220; i++) {
    ctx.fillStyle = `rgba(170,210,110,${0.5 + rand() * 0.3})`;
    ctx.beginPath();
    ctx.arc(rand() * W, rand() * H, 0.6 + rand() * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}
