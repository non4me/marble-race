// Start-of-track castle gate (msgs 1761/1781/1789/1795/1801/1807). See
// docs/design/start_castle.md for the design spec; this module is a direct
// port of the approved preview at /tmp/start_castle_preview_v2.html.
//
// Public API: `buildStartCastle()` returns a `StartCastle` object with the
// castle root group + an animated `setGate(0..1)` controller. Caller is
// responsible for positioning + lifecycle (advancing the gate state per
// round phase, e.g. closed during BETTING_OPEN, opening at BETTING_CLOSED
// entry).

import * as THREE from "three";

// ── Procedural textures ────────────────────────────────────────────────────

export function stoneMasonryTexture(opts: {
  baseR?: number; baseG?: number; baseB?: number;
  mortarR?: number; mortarG?: number; mortarB?: number;
  cols?: number; rows?: number; size?: number;
} = {}): THREE.CanvasTexture {
  const {
    baseR = 164, baseG = 152, baseB = 128,
    mortarR = 70, mortarG = 58, mortarB = 42,
    cols = 10, rows = 22, size = 1024,
  } = opts;
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const g = cv.getContext("2d")!;
  g.fillStyle = `rgb(${mortarR},${mortarG},${mortarB})`;
  g.fillRect(0, 0, size, size);
  const bw = size / cols, bh = size / rows;
  for (let r = 0; r < rows; r++) {
    const offX = (r % 2 === 0) ? 0 : bw / 2;
    for (let c = -1; c < cols + 1; c++) {
      const x = c * bw + offX + 2;
      const y = r * bh + 2;
      const w = bw - 4, h = bh - 4;
      const tone = 0.78 + Math.random() * 0.38;
      const rr = Math.min(255, Math.round(baseR * tone));
      const gg = Math.min(255, Math.round(baseG * tone));
      const bb = Math.min(255, Math.round(baseB * tone));
      g.fillStyle = `rgb(${rr},${gg},${bb})`;
      const rad = 1.2;
      g.beginPath();
      g.moveTo(x + rad, y);
      g.lineTo(x + w - rad, y);
      g.quadraticCurveTo(x + w, y, x + w, y + rad);
      g.lineTo(x + w, y + h - rad);
      g.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
      g.lineTo(x + rad, y + h);
      g.quadraticCurveTo(x, y + h, x, y + h - rad);
      g.lineTo(x, y + rad);
      g.quadraticCurveTo(x, y, x + rad, y);
      g.fill();
      g.strokeStyle = "rgba(255,255,255,0.10)";
      g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(x + rad, y + 0.6); g.lineTo(x + w - rad, y + 0.6); g.stroke();
      g.strokeStyle = "rgba(0,0,0,0.20)";
      g.beginPath(); g.moveTo(x + rad, y + h - 0.6); g.lineTo(x + w - rad, y + h - 0.6); g.stroke();
      const spots = 6 + ((Math.random() * 6) | 0);
      for (let i = 0; i < spots; i++) {
        const sx = x + Math.random() * w, sy = y + Math.random() * h;
        g.fillStyle = `rgba(0,0,0,${0.04 + Math.random() * 0.10})`;
        g.fillRect(sx, sy, 1 + Math.random() * 1.6, 1 + Math.random() * 1.6);
      }
    }
  }
  for (let i = 0; i < 24; i++) {
    const x = Math.random() * size;
    const grd = g.createLinearGradient(x, 0, x, size);
    grd.addColorStop(0, "rgba(50,40,28,0)");
    grd.addColorStop(0.3, "rgba(50,40,28,0.10)");
    grd.addColorStop(1, "rgba(50,40,28,0.04)");
    g.fillStyle = grd;
    g.fillRect(x - 2, 0, 4 + Math.random() * 6, size);
  }
  const tx = new THREE.CanvasTexture(cv);
  tx.colorSpace = THREE.SRGBColorSpace;
  tx.wrapS = tx.wrapT = THREE.RepeatWrapping;
  tx.anisotropy = 8;
  return tx;
}

function clayTileTexture(size = 1024): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#3a1612"; g.fillRect(0, 0, size, size);
  const rowH = 36;
  for (let r = 0; r < Math.ceil(size / rowH) + 1; r++) {
    const y = r * rowH * 0.78;
    const cols = 22;
    const tw = size / cols;
    const off = (r % 2) ? tw / 2 : 0;
    for (let c = -1; c < cols + 1; c++) {
      const x = c * tw + off;
      const t = 0.78 + Math.random() * 0.35;
      const rr = Math.round(186 * t);
      const gg = Math.round(64 * t);
      const bb = Math.round(48 * t);
      g.fillStyle = `rgb(${rr},${gg},${bb})`;
      g.beginPath();
      g.moveTo(x + 1, y + rowH);
      g.lineTo(x + 1, y + rowH * 0.45);
      g.quadraticCurveTo(x + tw / 2, y - rowH * 0.05, x + tw - 1, y + rowH * 0.45);
      g.lineTo(x + tw - 1, y + rowH);
      g.closePath();
      g.fill();
      g.strokeStyle = "rgba(255,210,170,0.16)";
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(x + 2, y + rowH * 0.45);
      g.quadraticCurveTo(x + tw / 2, y - rowH * 0.04, x + tw - 2, y + rowH * 0.45);
      g.stroke();
      g.fillStyle = "rgba(0,0,0,0.32)";
      g.fillRect(x + 0.5, y + rowH - 4, tw - 1, 4);
      const spots = 3 + ((Math.random() * 4) | 0);
      for (let i = 0; i < spots; i++) {
        const sx = x + 2 + Math.random() * (tw - 4);
        const sy = y + rowH * 0.5 + Math.random() * (rowH * 0.4);
        g.fillStyle = `rgba(0,0,0,${0.10 + Math.random() * 0.15})`;
        g.fillRect(sx, sy, 1 + Math.random() * 2, 1 + Math.random() * 2);
      }
    }
  }
  const tx = new THREE.CanvasTexture(cv);
  tx.colorSpace = THREE.SRGBColorSpace;
  tx.wrapS = tx.wrapT = THREE.RepeatWrapping;
  tx.anisotropy = 8;
  return tx;
}

function oakPlankTexture(size = 1024, plankCount = 9): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = size; cv.height = size;
  const g = cv.getContext("2d")!;
  const plankW = size / plankCount;
  for (let p = 0; p < plankCount; p++) {
    const x = p * plankW;
    const t = 0.85 + Math.random() * 0.28;
    const r = Math.round(110 * t), gC = Math.round(76 * t), b = Math.round(46 * t);
    g.fillStyle = `rgb(${r},${gC},${b})`;
    g.fillRect(x, 0, plankW, size);
    for (let i = 0; i < 30; i++) {
      const yy = (i / 30) * size + Math.sin(i * 1.3 + p) * 6;
      g.strokeStyle = `rgba(${Math.round(50 + Math.random() * 30)},${Math.round(32 + Math.random() * 20)},${Math.round(18 + Math.random() * 12)},${0.20 + Math.random() * 0.18})`;
      g.lineWidth = 0.6 + Math.random() * 1.4;
      g.beginPath();
      g.moveTo(x + 2, yy);
      const segs = 16;
      for (let s = 1; s <= segs; s++) {
        const sx = x + (s / segs) * plankW;
        const ny = yy + Math.sin(s * 0.7 + p * 2.4 + i) * 1.6;
        g.lineTo(sx, ny);
      }
      g.stroke();
    }
    if (Math.random() < 0.5) {
      const kx = x + plankW * (0.3 + Math.random() * 0.4);
      const ky = size * (0.1 + Math.random() * 0.8);
      const kr = 6 + Math.random() * 8;
      const grd = g.createRadialGradient(kx, ky, 0, kx, ky, kr);
      grd.addColorStop(0, "#3b2616");
      grd.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = grd;
      g.beginPath(); g.arc(kx, ky, kr, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = "rgba(0,0,0,0.55)";
    g.fillRect(x + plankW - 1.5, 0, 1.5, size);
    g.fillStyle = "rgba(255,220,180,0.05)";
    g.fillRect(x, 0, 0.8, size);
  }
  const tx = new THREE.CanvasTexture(cv);
  tx.colorSpace = THREE.SRGBColorSpace;
  tx.wrapS = tx.wrapT = THREE.RepeatWrapping;
  tx.anisotropy = 8;
  return tx;
}

function checkeredFlagTex(): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = 192; cv.height = 128;
  const g = cv.getContext("2d")!;
  const cols = 8, rows = 6;
  const cw = 192 / cols, rh = 128 / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      g.fillStyle = ((r + c) & 1) ? "#0a0a0a" : "#f4f3ec";
      g.fillRect(c * cw, r * rh, cw + 0.5, rh + 0.5);
    }
  }
  g.strokeStyle = "rgba(60,50,30,0.35)";
  g.lineWidth = 2.5;
  g.strokeRect(1.25, 1.25, 189.5, 125.5);
  const tx = new THREE.CanvasTexture(cv);
  tx.colorSpace = THREE.SRGBColorSpace;
  return tx;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function arrowSlit(mat: THREE.Material, w = 0.18, h = 1.0, d = 0.32): THREE.Mesh {
  return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
}

// ── Tower builder ──────────────────────────────────────────────────────────

interface TowerParams {
  baseSize: number;
  bodyHeight: number;
  roofHeight: number;
  hasParapet?: boolean;
  archeryFloors?: number;
  /** When > 0 the tower sits ON something (no talus); body section spans
   *  [bodyBottomY, bodyHeight]. Used for the centre tower which is seated
   *  on top of the gatehouse. */
  bodyBottomY?: number;
}

function buildTower(
  p: TowerParams,
  mats: { stone: THREE.Material; stoneFine: THREE.Material; stoneBase: THREE.Material; tile: THREE.Material; iron: THREE.Material; finial: THREE.Material; flag: THREE.Material; window: THREE.Material },
): THREE.Group {
  const { baseSize, bodyHeight, roofHeight, hasParapet = true, archeryFloors = 1, bodyBottomY = 0 } = p;
  const g = new THREE.Group();
  const r = baseSize * 0.5;
  const onGround = bodyBottomY <= 0.001;
  let bodyStart = bodyBottomY;
  if (onGround) {
    const talusH = baseSize * 0.32;
    const talus = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 1.00, r * 1.15, talusH, 24, 1, false),
      mats.stoneBase,
    );
    talus.position.y = talusH / 2;
    talus.castShadow = true; talus.receiveShadow = true;
    g.add(talus);
    const stringCourse = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.18, 24, 1),
      mats.stoneFine,
    );
    stringCourse.position.y = talusH + 0.09;
    g.add(stringCourse);
    bodyStart = talusH;
  }
  const usableBodyH = bodyHeight - bodyStart;
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(r * 0.97, r, usableBodyH, 24, 4, false),
    mats.stone,
  );
  body.position.y = bodyStart + usableBodyH / 2;
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  for (let f = 0; f < archeryFloors; f++) {
    const yF = bodyStart + usableBodyH * (0.35 + f * 0.32);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const slit = arrowSlit(mats.window, 0.18, 1.1, 0.32);
      slit.position.set(Math.cos(a) * (r * 0.96), yF, Math.sin(a) * (r * 0.96));
      slit.rotation.y = -a;
      g.add(slit);
    }
  }
  if (hasParapet) {
    // Corbel ring
    const corbelCount = 16;
    const corbelGeo = new THREE.BoxGeometry(0.42, 0.32, 0.42);
    const corbel = new THREE.InstancedMesh(corbelGeo, mats.stoneFine, corbelCount);
    corbel.castShadow = true; corbel.receiveShadow = true;
    const mtx = new THREE.Matrix4();
    const e = new THREE.Euler();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    for (let i = 0; i < corbelCount; i++) {
      const a = (i / corbelCount) * Math.PI * 2;
      v.set(Math.cos(a) * (r * 0.97 + 0.18), 0, Math.sin(a) * (r * 0.97 + 0.18));
      e.set(0, -a, 0);
      q.setFromEuler(e);
      mtx.compose(v, q, new THREE.Vector3(1, 1, 1));
      corbel.setMatrixAt(i, mtx);
    }
    corbel.position.y = bodyHeight - 0.12;
    g.add(corbel);
    const upperString = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 1.08, r * 1.08, 0.18, 24, 1),
      mats.stoneFine,
    );
    upperString.position.y = bodyHeight + 0.18;
    g.add(upperString);
    // Crenellated parapet
    const merlonCount = 14;
    const mGeo = new THREE.BoxGeometry(baseSize * 0.16, 0.65, baseSize * 0.22);
    const ring = new THREE.InstancedMesh(mGeo, mats.stoneFine, merlonCount);
    ring.castShadow = true; ring.receiveShadow = true;
    for (let i = 0; i < merlonCount; i++) {
      const a = (i / merlonCount) * Math.PI * 2;
      v.set(Math.cos(a) * (r * 1.05), 0.65 / 2, Math.sin(a) * (r * 1.05));
      e.set(0, -a, 0);
      q.setFromEuler(e);
      mtx.compose(v, q, new THREE.Vector3(1, 1, 1));
      ring.setMatrixAt(i, mtx);
    }
    ring.position.y = bodyHeight + 0.30;
    g.add(ring);
  }
  // Roof + ring + spire + ball + flag
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(r * 1.08, roofHeight, 28, 8, false),
    mats.tile,
  );
  roof.position.y = bodyHeight + 0.55 + roofHeight / 2;
  roof.castShadow = true; roof.receiveShadow = true;
  g.add(roof);
  const roofRing = new THREE.Mesh(new THREE.TorusGeometry(r * 1.08, 0.10, 8, 28), mats.iron);
  roofRing.position.y = bodyHeight + 0.55;
  roofRing.rotation.x = Math.PI / 2;
  g.add(roofRing);
  const spireH = roofHeight * 0.55;
  const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, spireH, 8), mats.iron);
  spire.position.y = bodyHeight + 0.55 + roofHeight + spireH / 2;
  g.add(spire);
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), mats.finial);
  ball.position.y = bodyHeight + 0.55 + roofHeight + spireH * 0.5;
  g.add(ball);
  const flagW = baseSize * 0.50, flagH = baseSize * 0.34;
  const flag = new THREE.Mesh(new THREE.PlaneGeometry(flagW, flagH), mats.flag);
  flag.position.set(flagW / 2 + 0.06, bodyHeight + 0.55 + roofHeight + spireH * 0.78, 0);
  g.add(flag);
  return g;
}

// ── Curtain wall ───────────────────────────────────────────────────────────

function buildCurtainWall(
  width: number, height: number, depth: number,
  mats: { stone: THREE.Material; stoneFine: THREE.Material; stoneBase: THREE.Material; window: THREE.Material },
  withArrowSlits = true,
): THREE.Group {
  const g = new THREE.Group();
  // Vlad msg 1852 «убрать порожек»: the dark taper at the wall foot read as
  // a threshold/sill in front of the gate. The wall body now extends to the
  // ground with the regular stone material — no widened, darker base course.
  void mats.stoneBase;
  const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), mats.stone);
  body.position.y = height / 2;
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  const cordon = new THREE.Mesh(new THREE.BoxGeometry(width + 0.2, 0.20, depth + 0.2), mats.stoneFine);
  cordon.position.y = height - 0.6;
  g.add(cordon);
  // Corbel course
  const corbelCount = Math.max(6, Math.round(width / 0.65));
  const corbelGeo = new THREE.BoxGeometry((width / corbelCount) * 0.55, 0.28, depth + 0.32);
  const corbelInst = new THREE.InstancedMesh(corbelGeo, mats.stoneFine, corbelCount);
  const mtx = new THREE.Matrix4();
  for (let i = 0; i < corbelCount; i++) {
    const x = -width / 2 + (i + 0.5) * (width / corbelCount);
    mtx.makeTranslation(x, height - 0.30, 0);
    corbelInst.setMatrixAt(i, mtx);
  }
  g.add(corbelInst);
  // Crenellated parapet
  const merlonCount = Math.max(6, Math.round(width / 0.95));
  const mW = (width / merlonCount) * 0.60;
  const mInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(mW, 0.6, depth + 0.18), mats.stoneFine, merlonCount,
  );
  for (let i = 0; i < merlonCount; i++) {
    const x = -width / 2 + (i + 0.5) * (width / merlonCount);
    mtx.makeTranslation(x, height + 0.30, 0);
    mInst.setMatrixAt(i, mtx);
  }
  mInst.castShadow = true; mInst.receiveShadow = true;
  g.add(mInst);
  if (withArrowSlits) {
    const count = Math.max(1, Math.floor(width / 2.6));
    for (let i = 0; i < count; i++) {
      const x = -width / 2 + (i + 0.5) * (width / count);
      for (const sign of [+1, -1]) {
        const s = arrowSlit(mats.window, 0.18, 1.1, 0.32);
        s.position.set(x, height * 0.55, sign * (depth / 2 - 0.05));
        g.add(s);
      }
    }
  }
  return g;
}

// ── Chess-gate textures (Vlad msgs 2190→2228) ──────────────────────────────
// The gate leaves are two contrasting forged-metal panels: the LEFT leaf is
// black, veined and grainy; the RIGHT leaf is light matte. Each carries one big
// translucent chess emblem (queen ♛ on black, king ♚ on white). Designed live
// in the standalone gates.html mockup, approved msg 2228, ported here.

// leafMetalTex — a forged-metal leaf surface: vertical-sheen gradient + soft
// mottle + fine grain + (optional) seamless wandering veins. No surface узор
// (that lives on the emblem). ExtrudeGeometry gives faces world-coordinate UVs,
// so repeat 0.5 makes one 512px tile span 2 leaf-local units.
function leafMetalTex(
  base0: string, base1: string,
  opts: { dark?: boolean; veins?: boolean; grain?: number; mottle?: number } = {},
): THREE.CanvasTexture {
  const s = 512;
  const cv = document.createElement("canvas"); cv.width = cv.height = s;
  const g = cv.getContext("2d");
  if (!g) { return new THREE.CanvasTexture(cv); } // jsdom / no-2D fallback
  const grad = g.createLinearGradient(0, 0, s, 0);
  grad.addColorStop(0, base0); grad.addColorStop(0.5, base1); grad.addColorStop(1, base0);
  g.fillStyle = grad; g.fillRect(0, 0, s, s);
  for (let i = 0; i < (opts.mottle || 0); i++) {
    const v = opts.dark ? (Math.random() < 0.5 ? "8,8,12" : "40,42,50") : "180,182,188";
    g.fillStyle = `rgba(${v},0.10)`; g.beginPath(); g.arc(Math.random() * s, Math.random() * s, 18 + Math.random() * 60, 0, 7); g.fill();
  }
  const grainN = opts.grain || 420;
  for (let i = 0; i < grainN; i++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? "255,255,255" : "0,0,0"},${opts.dark ? 0.06 : 0.04})`;
    g.beginPath(); g.arc(Math.random() * s, Math.random() * s, 1.5 + Math.random() * 6, 0, 7); g.fill();
  }
  if (opts.veins) {
    g.lineCap = "round"; g.lineJoin = "round";
    const vein = (x0: number, y0: number, ang: number, len: number, col: string, lw: number) => {
      const n = 8, step = len / n; const pts: [number, number][] = [[x0, y0]]; let x = x0, y = y0, a = ang;
      for (let k = 0; k < n; k++) { a += (Math.random() - 0.5) * 0.5; x += Math.cos(a) * step; y += Math.sin(a) * step; pts.push([x, y]); }
      for (const dx of [-s, 0, s]) for (const dy of [-s, 0, s]) {
        g.save(); g.translate(dx, dy); g.strokeStyle = col; g.lineWidth = lw;
        g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (let k = 1; k < pts.length; k++) g.lineTo(pts[k][0], pts[k][1]); g.stroke(); g.restore();
      }
    };
    for (let v = 0; v < 11; v++) {
      const pale = Math.random() < 0.4;
      vein(Math.random() * s, Math.random() * s, Math.random() * Math.PI * 2, 170 + Math.random() * 230,
        pale ? "rgba(120,124,134,0.26)" : "rgba(48,50,58,0.55)", pale ? 1.1 : 2.2);
    }
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(0.5, 0.5);
  return t;
}

// grainBumpTex — fine grayscale grain + ridge streaks for the dark leaf's
// uneven forged micro-relief (bumpMap).
function grainBumpTex(): THREE.CanvasTexture {
  const s = 256;
  const cv = document.createElement("canvas"); cv.width = cv.height = s;
  const g = cv.getContext("2d");
  if (!g) { return new THREE.CanvasTexture(cv); }
  g.fillStyle = "#808080"; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 9000; i++) { const v = 128 + (Math.random() - 0.5) * 130; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(Math.random() * s, Math.random() * s, 1.4, 1.4); }
  g.lineCap = "round";
  for (let i = 0; i < 14; i++) {
    g.strokeStyle = Math.random() < 0.5 ? "rgba(40,40,40,0.5)" : "rgba(220,220,220,0.45)"; g.lineWidth = 1 + Math.random() * 2;
    g.beginPath(); let x = Math.random() * s, y = Math.random() * s, a = Math.random() * 7; g.moveTo(x, y);
    for (let k = 0; k < 6; k++) { a += (Math.random() - 0.5) * 0.6; x += Math.cos(a) * 22; y += Math.sin(a) * 22; g.lineTo(x, y); } g.stroke();
  }
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 3); return t;
}

// emblemTex — one big chess glyph (metallic vertical-sheen fill + contour) on a
// transparent canvas, for the leaf-face emblem plane. `cross` replaces the
// king's font finial (which renders as an "X") with a clean Greek "+" cross.
function emblemTex(ch: string, c0: string, c1: string, stroke: string, cross = false): THREE.CanvasTexture {
  const s = 512;
  const cv = document.createElement("canvas"); cv.width = cv.height = s;
  const g = cv.getContext("2d");
  if (!g) { return new THREE.CanvasTexture(cv); }
  g.clearRect(0, 0, s, s);
  g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round"; g.lineCap = "round";
  const fontPx = Math.round(s * 0.82), cx = s / 2, cy = s / 2 + s * 0.03;
  g.font = `${fontPx}px "Arial Unicode MS","DejaVu Sans","Segoe UI Symbol",sans-serif`;
  const grad = g.createLinearGradient(0, cy - fontPx * 0.45, 0, cy + fontPx * 0.45);
  grad.addColorStop(0, c0); grad.addColorStop(0.5, c1); grad.addColorStop(1, c0);
  g.fillStyle = grad; g.fillText(ch, cx, cy);
  g.lineWidth = 5; g.strokeStyle = stroke; g.strokeText(ch, cx, cy);
  if (cross) {
    const ty = cy - fontPx * 0.395;
    g.clearRect(cx - fontPx * 0.15, cy - fontPx * 0.56, fontPx * 0.30, fontPx * 0.25);
    const a = fontPx * 0.075, t = fontPx * 0.024;
    g.beginPath();
    g.moveTo(cx - t, ty - a); g.lineTo(cx + t, ty - a); g.lineTo(cx + t, ty - t);
    g.lineTo(cx + a, ty - t); g.lineTo(cx + a, ty + t); g.lineTo(cx + t, ty + t);
    g.lineTo(cx + t, ty + a); g.lineTo(cx - t, ty + a); g.lineTo(cx - t, ty + t);
    g.lineTo(cx - a, ty + t); g.lineTo(cx - a, ty - t); g.lineTo(cx - t, ty - t);
    g.closePath(); g.fillStyle = c1; g.fill();
    g.lineWidth = 5; g.strokeStyle = stroke; g.stroke();
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

// ── Royal interior (Crimson Hall, Vlad msg 2244) ───────────────────────────
// A throne-room diorama built BEHIND the gate (castle-local +Z) so it shows
// through the arch when the leaves swing open. Approved variant C.
function checkerTex(aHex: string, bHex: string, n = 8): THREE.CanvasTexture {
  const s = 512, cv = document.createElement("canvas"); cv.width = cv.height = s; const g = cv.getContext("2d");
  if (!g) { return new THREE.CanvasTexture(cv); }
  const c = s / n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { g.fillStyle = (x + y) % 2 ? aHex : bHex; g.fillRect(x * c, y * c, c, c); }
  for (let i = 0; i < 200; i++) { g.fillStyle = "rgba(255,255,255,0.03)"; g.fillRect(Math.random() * s, Math.random() * s, 40 + Math.random() * 80, 1); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}
function carpetTex(field: string): THREE.CanvasTexture {
  const s = 256, cv = document.createElement("canvas"); cv.width = cv.height = s; const g = cv.getContext("2d");
  if (!g) { return new THREE.CanvasTexture(cv); }
  g.fillStyle = field; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 600; i++) { g.fillStyle = `rgba(0,0,0,${0.04 + Math.random() * 0.05})`; g.fillRect(Math.random() * s, Math.random() * s, 2, 2); }
  g.strokeStyle = "#b9892f"; g.lineWidth = 10; g.strokeRect(18, 0, s - 36, s);
  g.strokeStyle = "#e8c869"; g.lineWidth = 3; g.strokeRect(30, 0, s - 60, s);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 4); return t;
}
function bannerTex(bg: string): THREE.CanvasTexture {
  const s = 512, cv = document.createElement("canvas"); cv.width = cv.height = s; const g = cv.getContext("2d");
  if (!g) { return new THREE.CanvasTexture(cv); }
  g.fillStyle = bg; g.fillRect(0, 0, s, s);
  for (let x = 0; x < s; x += 16) { g.fillStyle = `rgba(0,0,0,${0.05 + 0.05 * Math.abs(Math.sin(x))})`; g.fillRect(x, 0, 8, s); }
  g.strokeStyle = "#d4af37"; g.lineWidth = 14; g.strokeRect(28, 20, s - 56, s - 40);
  const cx = s / 2, cy = s * 0.42; g.fillStyle = "#e7c768"; g.strokeStyle = "#9c7a28"; g.lineWidth = 4;
  g.beginPath(); g.moveTo(cx - 90, cy + 40); g.lineTo(cx + 90, cy + 40); g.lineTo(cx + 78, cy + 70); g.lineTo(cx - 78, cy + 70); g.closePath(); g.fill(); g.stroke();
  const pts: [number, number][] = [[-90, -60], [-45, 10], [0, -80], [45, 10], [90, -60]];
  g.beginPath(); g.moveTo(cx - 90, cy + 40); for (const [px, py] of pts) g.lineTo(cx + px, cy + py); g.lineTo(cx + 90, cy + 40); g.closePath(); g.fill(); g.stroke();
  for (const px of [-45, 0, 45]) { g.fillStyle = "#b22"; g.beginPath(); g.arc(cx + px, cy - 6, 9, 0, 7); g.fill(); }
  g.fillStyle = "#e7c768"; for (const [px, py] of pts) { g.beginPath(); g.arc(cx + px, cy + py, 11, 0, 7); g.fill(); }
  g.fillRect(cx - 6, cy - 130, 12, 50); g.fillRect(cx - 22, cy - 112, 44, 12);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

// buildThroneRoom builds the Crimson Hall in castle-local units, extending from
// the gate (z≈0) back into +Z, throne facing −Z (toward the opening). All
// render-only: no colliders, no sim contact. Lights are children so they ride
// with the group; their `distance` is in WORLD units (castle scale ×2.4).
function buildThroneRoom(): THREE.Group {
  const g = new THREE.Group();
  const HW = 4.6, WH = 8.0, DEPTH = 11, backZ = DEPTH;
  // fog:false on every room material — the hall sits deep behind the gate, so
  // scene fog would wash it pale-blue; excluding it keeps the crimson+gold rich
  // and reads as a glowing portal through the arch (Vlad msg 2244).
  const matGoldR = new THREE.MeshStandardMaterial({ color: 0xc9a23a, roughness: 0.32, metalness: 0.92, fog: false });
  const matGoldDeep = new THREE.MeshStandardMaterial({ color: 0x9c7a28, roughness: 0.42, metalness: 0.88, fog: false });
  const matVelvet = new THREE.MeshStandardMaterial({ color: 0x5e0c14, roughness: 0.9, metalness: 0.0, fog: false });
  const matWall = new THREE.MeshStandardMaterial({ map: stoneMasonryTexture({ baseR: 92, baseG: 72, baseB: 50, cols: 10, rows: 16 }), color: 0x6a5238, roughness: 0.96, fog: false });
  const floorTex = checkerTex("#15140f", "#caa23a", 8); floorTex.repeat.set(8, 8);
  const matFloor = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.3, metalness: 0.4, fog: false });
  const matCarpet = new THREE.MeshStandardMaterial({ map: carpetTex("#5e0c14"), roughness: 0.95, fog: false });
  const matBanner = new THREE.MeshStandardMaterial({ map: bannerTex("#5e0c14"), roughness: 0.9, side: THREE.DoubleSide, fog: false });

  // shell: floor, back + side walls, ceiling
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, DEPTH + 4), matFloor);
  floor.rotation.x = -Math.PI / 2; floor.position.set(0, 0.02, DEPTH / 2 - 1); floor.receiveShadow = true; g.add(floor);
  const back = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2 + 2, WH + 4), matWall); back.position.set(0, (WH + 4) / 2, backZ); g.add(back);
  for (const sx of [-1, 1]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(DEPTH, WH + 4), matWall); w.rotation.y = sx * Math.PI / 2; w.position.set(sx * HW, (WH + 4) / 2, DEPTH / 2); g.add(w); }
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, DEPTH), new THREE.MeshStandardMaterial({ color: 0x1c1410, roughness: 1 })); ceil.rotation.x = Math.PI / 2; ceil.position.set(0, WH, DEPTH / 2); g.add(ceil);

  // crimson carpet runner
  const carpet = new THREE.Mesh(new THREE.PlaneGeometry(2.4, DEPTH), matCarpet); carpet.rotation.x = -Math.PI / 2; carpet.position.set(0, 0.05, DEPTH / 2 - 0.5); g.add(carpet);

  // gold columns + velvet drapes between them
  const colH = 6.4;
  for (let i = 0; i < 3; i++) {
    const z = 2.4 + i * 3.0;
    for (const sx of [-1, 1]) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.74, 0.55, 16), matGoldDeep); base.position.set(sx * 3.0, 0.28, z); g.add(base);
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.5, colH, 20), matGoldR); shaft.position.set(sx * 3.0, 0.55 + colH / 2, z); g.add(shaft);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.74, 0.5, 0.6, 16), matGoldR); cap.position.set(sx * 3.0, 0.55 + colH + 0.3, z); g.add(cap);
      const drape = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 5.4), matVelvet); drape.position.set(sx * (HW - 0.08), 4.4, z); drape.rotation.y = sx * Math.PI / 2; g.add(drape);
    }
  }

  // throne on a 2-step dais, facing −Z (toward the gate)
  for (let s = 0; s < 2; s++) { const step = new THREE.Mesh(new THREE.BoxGeometry(5.4 - s * 1.4, 0.4, 3.4 - s * 1.0), matCarpet.clone()); step.position.set(0, 0.2 + s * 0.4, backZ - 1.6 + s * 0.4); g.add(step); }
  const seat = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.5, 1.8), matGoldR); seat.position.set(0, 1.55, backZ - 1.4); g.add(seat);
  const tback = new THREE.Mesh(new THREE.BoxGeometry(2.0, 3.2, 0.4), matGoldR); tback.position.set(0, 3.2, backZ - 0.7); g.add(tback);
  const cushS = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.24, 1.4), matVelvet); cushS.position.set(0, 1.85, backZ - 1.3); g.add(cushS);
  const cushB = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.4, 0.16), matVelvet); cushB.position.set(0, 3.2, backZ - 0.52); g.add(cushB);
  for (const sx of [-1, 1]) { const arm = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.7, 1.8), matGoldR); arm.position.set(sx * 1.0, 2.0, backZ - 1.4); g.add(arm);
    const fin = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), matGoldR); fin.position.set(sx * 0.95, 4.7, backZ - 0.7); g.add(fin); }
  // canopy over the throne
  const canopy = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.4, 1.9), matVelvet); canopy.position.set(0, 8.0, backZ - 1.2); g.add(canopy);
  for (const sx of [-1, 1]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 6.8, 8), matGoldR); post.position.set(sx * 1.6, 4.4, backZ - 0.9); g.add(post); }
  // crown banner on the back wall behind the throne
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 5.8), matBanner); banner.position.set(0, 5.4, backZ - 0.2); g.add(banner);

  // braziers flanking the throne — flame orb (emissive) + warm light
  const flameMat = new THREE.MeshStandardMaterial({ color: 0xff8a30, emissive: 0xff7a20, emissiveIntensity: 2.4, roughness: 0.5, fog: false });
  for (const sx of [-1, 1]) {
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 2.0, 10), matGoldDeep); stem.position.set(sx * 2.0, 1.0, backZ - 4.0); g.add(stem);
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.3, 0.5, 14), matGoldDeep); bowl.position.set(sx * 2.0, 2.2, backZ - 4.0); g.add(bowl);
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10), flameMat); flame.position.set(sx * 2.0, 2.6, backZ - 4.0); flame.scale.y = 1.5; g.add(flame);
    const bl = new THREE.PointLight(0xff8030, 6.0, 26); bl.position.set(sx * 2.0, 3.0, backZ - 4.0); g.add(bl);
  }
  // warm ambient point lights down the hall (distance in WORLD units; castle ×2.4)
  const l1 = new THREE.PointLight(0xffb060, 5.0, 34); l1.position.set(0, 6.0, 3.5); g.add(l1);
  const l2 = new THREE.PointLight(0xffa850, 4.5, 32); l2.position.set(0, 6.0, 8.0); g.add(l2);
  return g;
}

// ── Gatehouse + double-leaf gates ──────────────────────────────────────────

interface Gates {
  leafLeft: THREE.Group;
  leafRight: THREE.Group;
}

function buildGatehouse(
  outerWidth: number, outerHeight: number,
  openingWidth: number, openingHeight: number,
  depth: number,
  mats: { stone: THREE.Material; stoneFine: THREE.Material; oak: THREE.Material; iron: THREE.Material; ironStud: THREE.Material; window: THREE.Material; stoneTx: THREE.Texture; leafDark: THREE.Material; leafLight: THREE.Material; emblemQueen: THREE.Material; emblemKing: THREE.Material; gold: THREE.Material },
): { group: THREE.Group; gates: Gates } {
  const g = new THREE.Group();
  const ow = openingWidth, oh = openingHeight;
  const archR = ow / 2;
  const springer = oh - archR;
  // DIAG msg 1955: decompose the frame into 3 separate primitives and push
  // each apart by DECOMPOSE_SPREAD so Vlad can see which piece carries the
  // residual dark element. Set DECOMPOSE_SPREAD to 0 to bring them back to
  // their normal layout; set DECOMPOSE_FRAME to false to restore the original
  // single ExtrudeGeometry (frame + arch hole).
  const DECOMPOSE_FRAME = false;
  const DECOMPOSE_SPREAD = 0; // gatehouse-local units; world = ×2.4
  // DIAG msg 1973: hide the frame entirely (no decomposed boxes, no original
  // ExtrudeGeometry) — leaves only the leaves + voussoir ring + grille (if
  // their own flags allow).
  const HIDE_FRAME = false;
  const jambWidth = (outerWidth - ow) / 2; // 1.2
  const jambHeight = oh;                   // 6.8
  const lintelHeight = outerHeight - oh;   // 2.6
  const stoneMat = new THREE.MeshStandardMaterial({
    map: mats.stoneTx.clone(), roughness: 0.92, metalness: 0.0,
  });
  (stoneMat.map as THREE.Texture).needsUpdate = true;
  (stoneMat.map as THREE.Texture).repeat.set(outerWidth / 2.0, outerHeight / 2.5);

  // DIAG msg 1977: build the frame as INDIVIDUAL stone blocks (brickwork)
  // instead of one ExtrudeGeometry slab — same principle as the voussoir
  // ring around the arch. Each brick is a separate beveled BoxGeometry
  // with a slight color variation. Bricks outside the arch hole only.
  const BUILD_BRICK_FRAME = true;
  if (HIDE_FRAME) {
    // Frame skipped entirely (msg 1973).
  } else if (BUILD_BRICK_FRAME) {
    const brickW = 0.70;
    const brickH = 0.40;
    const brickD = depth; // full frame depth so the brick spans the wall
    const mortar = 0.04;  // gap between bricks
    const baseRGB: [number, number, number] = [0.66, 0.62, 0.52]; // warm grey
    const xMin = -outerWidth / 2, xMax = outerWidth / 2;
    const yMin = 0, yMax = outerHeight;
    const courseH = brickH;
    const rows = Math.floor((yMax - yMin) / courseH);
    // msg 1991: CLIP each brick to the opening contour instead of skipping it
    // whole. The old skip-if-footprint-enters-hole logic left a running-bond
    // SAWTOOTH inner edge (each course ended at a different x), so the scene
    // background showed through the notches beside the gate leaves. Clipping
    // makes every course end flush — at |x| = ow/2 on the rectangular jambs and
    // along the arch curve above the springer — sealing the magenta gap.
    const holeHalfAt = (y: number): number => {
      if (y < springer) return ow / 2;                          // rectangular jamb
      const dy = y - springer;
      return dy < archR ? Math.sqrt(archR * archR - dy * dy) : 0; // arch curve
    };
    for (let r = 0; r < rows; r++) {
      const yLo = yMin + r * courseH;
      const yHi = yLo + courseH - mortar;
      const yMid = (yLo + yHi) / 2;
      const offset = (r % 2 === 1) ? brickW / 2 : 0;
      const holeHalf = holeHalfAt(yMid);
      // Walk left to right
      let xL = xMin - brickW + offset;
      while (xL < xMax) {
        let x0 = Math.max(xL, xMin);
        let x1 = Math.min(xL + brickW - mortar, xMax);
        // Trim the brick so its span never enters the opening (-holeHalf, holeHalf).
        if (holeHalf > 0 && x1 > -holeHalf && x0 < holeHalf) {
          if ((x0 + x1) / 2 <= 0) x1 = Math.min(x1, -holeHalf); // left brick: trim inner edge
          else x0 = Math.max(x0, holeHalf);                     // right brick: trim inner edge
        }
        const w = x1 - x0;
        if (w > 0.05) {
          const cx = (x0 + x1) / 2;
          const geo = new THREE.BoxGeometry(w, courseH - mortar, brickD);
          const matBrick = new THREE.MeshStandardMaterial({
            color: new THREE.Color().setRGB(
              Math.min(1, baseRGB[0] * (0.85 + Math.random() * 0.30)),
              Math.min(1, baseRGB[1] * (0.85 + Math.random() * 0.30)),
              Math.min(1, baseRGB[2] * (0.85 + Math.random() * 0.30)),
            ),
            roughness: 0.92,
            metalness: 0.0,
          });
          const brick = new THREE.Mesh(geo, matBrick);
          brick.position.set(cx, yMid, 0);
          brick.castShadow = true; brick.receiveShadow = true;
          g.add(brick);
        }
        xL += brickW;
      }
    }
  } else if (DECOMPOSE_FRAME) {
    // Left jamb (box).
    const leftJamb = new THREE.Mesh(new THREE.BoxGeometry(jambWidth, jambHeight, depth), stoneMat);
    leftJamb.position.set(-(outerWidth + ow) / 4 - DECOMPOSE_SPREAD, jambHeight / 2, 0);
    leftJamb.castShadow = true; leftJamb.receiveShadow = true;
    g.add(leftJamb);
    // Right jamb (box).
    const rightJamb = new THREE.Mesh(new THREE.BoxGeometry(jambWidth, jambHeight, depth), stoneMat);
    rightJamb.position.set((outerWidth + ow) / 4 + DECOMPOSE_SPREAD, jambHeight / 2, 0);
    rightJamb.castShadow = true; rightJamb.receiveShadow = true;
    g.add(rightJamb);
    // Lintel (box). DIAG msg 1958: positioned BELOW the jambs in the
    // magenta gap so it stays inside the camera frustum (its natural
    // gatehouse-local Y=8.1 ends up at world Y=19+ — above viewport).
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(outerWidth, lintelHeight, depth), stoneMat);
    lintel.position.set(0, -3, 0);
    lintel.castShadow = true; lintel.receiveShadow = true;
    g.add(lintel);
  } else {
    // Original single-mesh frame with arch hole.
    const s = new THREE.Shape();
    s.moveTo(-outerWidth / 2, 0);
    s.lineTo(-outerWidth / 2, outerHeight);
    s.lineTo(outerWidth / 2, outerHeight);
    s.lineTo(outerWidth / 2, 0);
    s.lineTo(-outerWidth / 2, 0);
    const hole = new THREE.Path();
    hole.moveTo(-ow / 2, 0);
    hole.lineTo(-ow / 2, springer);
    const arcSegs = 36;
    for (let i = 1; i <= arcSegs; i++) {
      const a = Math.PI - (i / arcSegs) * Math.PI;
      hole.lineTo(Math.cos(a) * archR, springer + Math.sin(a) * archR);
    }
    hole.lineTo(ow / 2, 0);
    hole.lineTo(-ow / 2, 0);
    s.holes.push(hole);
    const frameGeo = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false });
    const frame = new THREE.Mesh(frameGeo, stoneMat);
    frame.position.z = -depth / 2;
    frame.castShadow = true; frame.receiveShadow = true;
    g.add(frame);
  }
  // Parapet + corbel across the gatehouse top
  const merlonCount = 9;
  const mGeo = new THREE.BoxGeometry((outerWidth / merlonCount) * 0.60, 0.65, depth + 0.18);
  const mInst = new THREE.InstancedMesh(mGeo, mats.stoneFine, merlonCount);
  const mtx = new THREE.Matrix4();
  for (let i = 0; i < merlonCount; i++) {
    const x = -outerWidth / 2 + (i + 0.5) * (outerWidth / merlonCount);
    mtx.makeTranslation(x, outerHeight + 0.32, 0);
    mInst.setMatrixAt(i, mtx);
  }
  mInst.castShadow = true; mInst.receiveShadow = true;
  g.add(mInst);
  const corbelGeo = new THREE.BoxGeometry((outerWidth / merlonCount) * 0.72, 0.28, depth + 0.32);
  const corbelInst = new THREE.InstancedMesh(corbelGeo, mats.stoneFine, merlonCount);
  for (let i = 0; i < merlonCount; i++) {
    const x = -outerWidth / 2 + (i + 0.5) * (outerWidth / merlonCount);
    mtx.makeTranslation(x, outerHeight - 0.20, 0);
    corbelInst.setMatrixAt(i, mtx);
  }
  g.add(corbelInst);

  // Voussoir ring + carved ornament
  // DIAG msg 1926: wrap voussoir+ornament output in a sub-group so it can
  // be toggled independently of frame/leaves/torches.
  const voussoirGroup = new THREE.Group();
  voussoirGroup.name = "VoussoirRing";
  const HIDE_VOUSSOIR_RING = false;
  voussoirGroup.visible = !HIDE_VOUSSOIR_RING;
  g.add(voussoirGroup);
  {
    const R_in = archR;
    const voussThk = 0.55;
    const R_out = R_in + voussThk;
    const vCount = 11;
    const projZ = 0.32;
    const frontZ = depth / 2 + 0.001;
    const keyIdx = (vCount - 1) / 2;
    const dtheta = Math.PI / vCount;

    function buildChevron(a0: number, a1: number, isKey: boolean): THREE.Mesh {
      const rMid = R_in + voussThk * 0.72;
      const aMid = (a0 + a1) / 2;
      const cx = Math.cos(aMid) * rMid;
      const cy = springer + Math.sin(aMid) * rMid;
      const tan = new THREE.Vector2(-Math.sin(aMid), Math.cos(aMid));
      const chevW = voussThk * 0.42, chevD = voussThk * 0.30;
      const v = [
        new THREE.Vector2(-chevW / 2, 0),
        new THREE.Vector2(0, chevD * 0.55),
        new THREE.Vector2(chevW / 2, 0),
        new THREE.Vector2(0, -chevD * 0.55),
      ];
      const cs = new THREE.Shape();
      cs.moveTo(v[0]!.x, v[0]!.y);
      cs.lineTo(v[1]!.x, v[1]!.y);
      cs.lineTo(v[2]!.x, v[2]!.y);
      cs.lineTo(v[3]!.x, v[3]!.y);
      cs.lineTo(v[0]!.x, v[0]!.y);
      const inner = new THREE.Path();
      const k = 0.55;
      inner.moveTo(v[0]!.x * k, v[0]!.y * k);
      inner.lineTo(v[1]!.x * k, v[1]!.y * k);
      inner.lineTo(v[2]!.x * k, v[2]!.y * k);
      inner.lineTo(v[3]!.x * k, v[3]!.y * k);
      inner.lineTo(v[0]!.x * k, v[0]!.y * k);
      cs.holes.push(inner);
      const geo = new THREE.ExtrudeGeometry(cs, {
        depth: 0.08, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.015, bevelSegments: 1,
      });
      const matOrn = (mats.stoneFine as THREE.MeshStandardMaterial).clone();
      matOrn.color = new THREE.Color(isKey ? 0xb6a888 : 0xa39378);
      const m = new THREE.Mesh(geo, matOrn);
      m.castShadow = true; m.receiveShadow = true;
      m.position.set(cx, cy, 0);
      m.rotation.z = Math.atan2(tan.y, tan.x) - Math.PI / 2;
      return m;
    }
    function buildKeystoneRosette(): THREE.Mesh {
      const r0 = R_in + voussThk * 1.05;
      const cx = 0, cy = springer + r0;
      const petals = 6;
      const outer = 0.20;
      const shape = new THREE.Shape();
      for (let i = 0; i <= petals * 2; i++) {
        const a = (i / (petals * 2)) * Math.PI * 2;
        const rr = (i % 2 === 0) ? outer : outer * 0.55;
        const x = Math.cos(a) * rr;
        const y = Math.sin(a) * rr;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      }
      const center = new THREE.Path();
      center.absarc(0, 0, 0.07, 0, Math.PI * 2, true);
      shape.holes.push(center);
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: 0.10, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.018, bevelSegments: 2,
      });
      const matRose = (mats.stoneFine as THREE.MeshStandardMaterial).clone();
      matRose.color = new THREE.Color(0xc0b094);
      const m = new THREE.Mesh(geo, matRose);
      m.position.set(cx, cy, 0);
      m.castShadow = true; m.receiveShadow = true;
      return m;
    }

    for (let i = 0; i < vCount; i++) {
      const a0 = Math.PI - i * dtheta;
      const a1 = a0 - dtheta;
      const isKey = i === keyIdx;
      const r0 = R_in;
      const r1 = isKey ? R_out + 0.18 : R_out;
      const p1: [number, number] = [Math.cos(a0) * r0, springer + Math.sin(a0) * r0];
      const p2: [number, number] = [Math.cos(a1) * r0, springer + Math.sin(a1) * r0];
      const p3: [number, number] = [Math.cos(a1) * r1, springer + Math.sin(a1) * r1];
      const p4: [number, number] = [Math.cos(a0) * r1, springer + Math.sin(a0) * r1];
      const shape = new THREE.Shape();
      shape.moveTo(p1[0], p1[1]);
      shape.lineTo(p2[0], p2[1]);
      shape.lineTo(p3[0], p3[1]);
      shape.lineTo(p4[0], p4[1]);
      shape.lineTo(p1[0], p1[1]);
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: projZ, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelOffset: -0.01, bevelSegments: 1,
      });
      const tone = 0.86 + Math.random() * 0.22;
      const matVouss = (mats.stoneFine as THREE.MeshStandardMaterial).clone();
      matVouss.color = new THREE.Color().setRGB(
        Math.min(1, (isKey ? 0.95 : 0.84) * tone),
        Math.min(1, (isKey ? 0.92 : 0.80) * tone),
        Math.min(1, (isKey ? 0.84 : 0.70) * tone),
      );
      const mesh = new THREE.Mesh(geo, matVouss);
      mesh.position.z = frontZ;
      mesh.castShadow = true; mesh.receiveShadow = true;
      voussoirGroup.add(mesh);
      const orn = isKey ? buildKeystoneRosette() : buildChevron(a0, a1, isKey);
      orn.position.z = frontZ + projZ + 0.001;
      voussoirGroup.add(orn);
    }
  }

  // Murder-hole grille indicator (inside tunnel above doors)
  // Vlad msg 1969: hidden by default — the original implementation had a
  // `grille.add(mesh).position.set(...)` chain bug (add() returns the group,
  // not the mesh), so all 6 vertical + 3 horizontal bars collapsed to a
  // single dark point that read as a mysterious horizontal strip across the
  // arch (msg 1967). Bars wouldn't have been visually correct anyway.
  const HIDE_GRILLE = true;
  if (!HIDE_GRILLE) {
    const grille = new THREE.Group();
    const ww = ow * 0.6, hh = 0.5;
    const bars = 5;
    for (let i = 0; i <= bars; i++) {
      const xb = -ww / 2 + (i / bars) * ww;
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.06, hh, 0.06), mats.iron);
      m.position.set(xb, 0, 0);
      grille.add(m);
    }
    for (let i = 0; i <= 2; i++) {
      const yb = -hh / 2 + (i / 2) * hh;
      const m = new THREE.Mesh(new THREE.BoxGeometry(ww, 0.06, 0.06), mats.iron);
      m.position.set(0, yb, 0);
      grille.add(m);
    }
    grille.position.set(0, oh + 0.7, depth / 2 - 0.05);
    g.add(grille);
  }

  // Torches flanking the gate (front face)
  // DIAG msg 1950: wrap torches (bracket+pole+basket+flame) in a sub-group
  // so they can be toggled independently.
  const torchesGroup = new THREE.Group();
  torchesGroup.name = "Torches";
  const HIDE_TORCHES = false;
  torchesGroup.visible = !HIDE_TORCHES;
  g.add(torchesGroup);
  const torchY = oh * 0.55;
  const torchX = ow / 2 + 0.55;
  for (const sx of [-1, 1]) {
    const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.6, 0.18), mats.iron);
    bracket.position.set(sx * torchX, torchY, depth / 2 + 0.12);
    torchesGroup.add(bracket);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.9, 6), mats.iron);
    pole.position.set(sx * torchX, torchY + 0.3, depth / 2 + 0.24);
    pole.rotation.x = -0.18;
    torchesGroup.add(pole);
    const basket = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.12, 0.22, 10, 1, true), mats.iron);
    basket.position.set(sx * torchX, torchY + 0.78, depth / 2 + 0.30);
    torchesGroup.add(basket);
    // Flame light + billboard (handled by parent through `flameLights` returned).
    const flame = new THREE.PointLight(0xffa648, 1.6, 18, 1.8);
    flame.position.set(sx * torchX, torchY + 0.95, depth / 2 + 0.35);
    torchesGroup.add(flame);
  }

  // Double-leaf gates with curved-top shape
  const leafThickness = 0.22;
  const archSegs = 24;
  function buildLeaf(side: 1 | -1): THREE.Group {
    const leaf = new THREE.Group();
    const shape = new THREE.Shape();
    const meet = side * archR;
    if (side > 0) {
      shape.moveTo(0, 0);
      shape.lineTo(meet, 0);
      shape.lineTo(meet, oh);
      for (let i = 1; i <= archSegs; i++) {
        const a = Math.PI / 2 + (i / archSegs) * (Math.PI / 2);
        const wx = Math.cos(a) * archR;
        const wy = springer + Math.sin(a) * archR;
        shape.lineTo(wx + archR, wy);
      }
      shape.lineTo(0, 0);
    } else {
      shape.moveTo(meet, 0);
      shape.lineTo(0, 0);
      shape.lineTo(0, springer);
      for (let i = 1; i <= archSegs; i++) {
        const a = (i / archSegs) * (Math.PI / 2);
        const wx = Math.cos(a) * archR;
        const wy = springer + Math.sin(a) * archR;
        shape.lineTo(wx - archR, wy);
      }
      shape.lineTo(meet, 0);
    }
    const planksGeo = new THREE.ExtrudeGeometry(shape, {
      depth: leafThickness, bevelEnabled: false, curveSegments: 8,
    });
    planksGeo.translate(0, 0, -leafThickness / 2);
    // Vlad msgs 2200/2203/2218/2228: contrasting chess leaves, no накладки.
    // side +1 = LEFT leaf = black veined/grainy metal (queen ♛);
    // side −1 = RIGHT leaf = light matte metal (king ♚). All straps, studs,
    // hinge bands and the iron arch band are gone — only a big emblem + a gold
    // ring handle remain. (Bonus: removing the straps also retires the msg 1869
    // dark-band-over-marble occluder for good.)
    const planks = new THREE.Mesh(planksGeo, side > 0 ? mats.leafDark : mats.leafLight);
    planks.castShadow = true; planks.receiveShadow = true;
    leaf.add(planks);
    // Vlad msg 2229: the decorated face must point at the viewer. The castle is
    // rotated π about Y (Race3D), so the leaf-local +Z face ends up facing AWAY
    // from the camera — the emblems/rings belong on the local −Z face.
    const faceZ = -(leafThickness / 2 + 0.02);

    // big inlaid emblem, centred on the leaf's panel, in the upper area
    const emb = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 4.0),
      side > 0 ? mats.emblemQueen : mats.emblemKing,
    );
    emb.position.set(side * (archR / 2), springer * 1.16, faceZ);
    leaf.add(emb);

    // gold ring handle at the meeting edge (boss + ring, facing the camera)
    const ringX = side * (archR - 0.5), ringY = springer * 0.55;
    const boss = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), mats.gold);
    boss.scale.set(1, 1, 0.5); boss.position.set(ringX, ringY, faceZ - 0.02);
    leaf.add(boss);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.05, 10, 22), mats.gold);
    ring.position.set(ringX, ringY - 0.24, faceZ - 0.05);
    leaf.add(ring);
    return leaf;
  }
  const gatesPivotGroup = new THREE.Group();
  gatesPivotGroup.position.set(0, 0, depth / 2 - leafThickness / 2);
  const leafLeft = buildLeaf(+1);
  leafLeft.position.x = -ow / 2;
  const leafRight = buildLeaf(-1);
  leafRight.position.x = +ow / 2;
  gatesPivotGroup.add(leafLeft, leafRight);
  g.add(gatesPivotGroup);
  return { group: g, gates: { leafLeft, leafRight } };
}

// ── Public API ─────────────────────────────────────────────────────────────

export interface StartCastle {
  /** Root group — caller places this in the scene. */
  group: THREE.Group;
  /** Set gate state instantly: 0 = closed, 1 = fully open. */
  setGate(v: number): void;
  /** Easing target. Render loop should call `tick(dt)` to advance toward it. */
  setGateTarget(v: number): void;
  /** Advance the gate animation by `dt` seconds. */
  tick(dt: number): void;
  /** Current gate state in [0, 1]. */
  getGate(): number;
  /** Dispose all GPU resources. */
  dispose(): void;
}

// Vlad msg 1919/1920: at 81° the open leaves sit at an oblique angle to the
// camera — their front face is backlit (interior PointLight is on the wrong
// side) and reads as a dark horizontal band across the arch bottom. Swing
// the full 90° so each leaf ends up EDGE-ON to a +Z camera, leaving only a
// leafThickness-wide silhouette instead of a full panel.
const SWING_RAD = Math.PI * 0.5; // 90° at full open

export function buildStartCastle(): StartCastle {
  // Shared textures + materials
  const stoneTx = stoneMasonryTexture({ baseR: 174, baseG: 162, baseB: 138, cols: 10, rows: 22 });
  const stoneTxFine = stoneMasonryTexture({ baseR: 184, baseG: 172, baseB: 148, cols: 8, rows: 14 });
  const stoneTxBase = stoneMasonryTexture({ baseR: 132, baseG: 122, baseB: 100, cols: 14, rows: 4 });
  const tileTx = clayTileTexture();
  const oakTx = oakPlankTexture();
  const flagTxAsset = checkeredFlagTex();

  const matStone = new THREE.MeshStandardMaterial({ map: stoneTx, roughness: 0.92, metalness: 0.0 });
  const matStoneFine = new THREE.MeshStandardMaterial({ map: stoneTxFine, roughness: 0.92, metalness: 0.0 });
  const matStoneBase = new THREE.MeshStandardMaterial({ map: stoneTxBase, roughness: 0.95, metalness: 0.0, color: 0xc8c0ad });
  const matTile = new THREE.MeshStandardMaterial({ map: tileTx, roughness: 0.75, metalness: 0.02 });
  const matOak = new THREE.MeshStandardMaterial({ map: oakTx, roughness: 0.78, metalness: 0.0 });
  const matIron = new THREE.MeshStandardMaterial({ color: 0x2a2622, roughness: 0.55, metalness: 0.75 });
  const matIronStud = new THREE.MeshStandardMaterial({ color: 0x1b1815, roughness: 0.40, metalness: 0.9 });
  const matFinial = new THREE.MeshStandardMaterial({ color: 0xc7ccd6, roughness: 0.45, metalness: 0.85 });
  const matWindow = new THREE.MeshStandardMaterial({ color: 0x0a0a14, emissive: 0xffaa44, emissiveIntensity: 1.6, roughness: 0.6 });
  const matFlag = new THREE.MeshStandardMaterial({ map: flagTxAsset, roughness: 0.8, side: THREE.DoubleSide });

  // Chess-gate leaf + emblem materials (Vlad msgs 2190→2228). LEFT leaf black
  // veined/grainy (queen), RIGHT leaf light matte (king); both emblems at 0.8
  // opacity. Gold ring handles.
  const matLeafDark = new THREE.MeshStandardMaterial({
    map: leafMetalTex("#0c0c10", "#1a1a20", { dark: true, veins: true, grain: 900, mottle: 26 }),
    bumpMap: grainBumpTex(), bumpScale: 0.35,
    color: 0xdfe4ee, roughness: 0.62, metalness: 0.38,
  });
  const matLeafLight = new THREE.MeshStandardMaterial({
    map: leafMetalTex("#c0c3ca", "#d8dbe1", {}),
    color: 0xeef0f3, roughness: 0.82, metalness: 0.22,
  });
  const matEmblemQueen = new THREE.MeshStandardMaterial({
    map: emblemTex("♛", "#dfe6f2", "#ffffff", "rgba(120,130,150,0.8)"),
    transparent: true, opacity: 0.8, alphaTest: 0.2, roughness: 0.34, metalness: 0.7,
    side: THREE.DoubleSide,
  });
  const matEmblemKing = new THREE.MeshStandardMaterial({
    map: emblemTex("♚", "#15171d", "#343843", "rgba(0,0,0,0.6)", true),
    transparent: true, opacity: 0.8, alphaTest: 0.2, roughness: 0.5, metalness: 0.4,
    side: THREE.DoubleSide,
  });
  const matGold = new THREE.MeshStandardMaterial({ color: 0xb9912f, roughness: 0.35, metalness: 0.95 });

  const towerMats = {
    stone: matStone, stoneFine: matStoneFine, stoneBase: matStoneBase,
    tile: matTile, iron: matIron, finial: matFinial, flag: matFlag, window: matWindow,
  };
  const wallMats = { stone: matStone, stoneFine: matStoneFine, stoneBase: matStoneBase, window: matWindow };
  const gateMats = { stone: matStone, stoneFine: matStoneFine, oak: matOak, iron: matIron, ironStud: matIronStud, window: matWindow, stoneTx, leafDark: matLeafDark, leafLight: matLeafLight, emblemQueen: matEmblemQueen, emblemKing: matEmblemKing, gold: matGold };

  const castle = new THREE.Group();
  castle.name = "StartCastle";

  // Towers
  const TWR = {
    left:   { baseSize: 3.6, bodyHeight: 7.4, roofHeight: 4.4, x: -12.5, archeryFloors: 1 },
    centre: { baseSize: 4.6, bodyHeight: 15.0, roofHeight: 6.0, x: 0.0,  archeryFloors: 2, bodyBottomY: 9.0 },
    right:  { baseSize: 4.0, bodyHeight: 8.8, roofHeight: 5.2, x: 12.5, archeryFloors: 1 },
  };
  const towerLeft = buildTower(TWR.left, towerMats);
  const towerCentre = buildTower(TWR.centre, towerMats);
  const towerRight = buildTower(TWR.right, towerMats);
  towerLeft.position.set(TWR.left.x, 0, 0);
  towerRight.position.set(TWR.right.x, 0, 0);
  towerCentre.position.set(TWR.centre.x, 0, 0.4);
  castle.add(towerLeft, towerCentre, towerRight);

  // Curtain walls — span from gatehouse outer edge to side tower inner edge
  // DIAG msg 1934: temp-hide for bisection.
  const HIDE_CURTAIN_WALLS = false;
  const GATE_HALF = 9.2 / 2;
  const leftInner = TWR.left.x + TWR.left.baseSize / 2;
  const rightInner = TWR.right.x - TWR.right.baseSize / 2;
  {
    const w = -GATE_HALF - leftInner;
    const cx = (-GATE_HALF + leftInner) / 2;
    const wall = buildCurtainWall(w, 6.0, 1.6, wallMats);
    wall.position.set(cx, 0, -0.4);
    wall.visible = !HIDE_CURTAIN_WALLS;
    castle.add(wall);
  }
  {
    const w = rightInner - GATE_HALF;
    const cx = (GATE_HALF + rightInner) / 2;
    const wall = buildCurtainWall(w, 6.0, 1.6, wallMats);
    wall.position.set(cx, 0, -0.4);
    wall.visible = !HIDE_CURTAIN_WALLS;
    castle.add(wall);
  }

  // Gatehouse + gates
  const gateHouse = buildGatehouse(9.2, 9.4, 7.4, 6.8, 3.4, gateMats);
  gateHouse.group.position.set(0, 0, 0.4);
  // DIAG msg 1930: temp-hide leaves (frame + voussoir-toggle remain).
  const HIDE_GATE_LEAVES = false;
  gateHouse.gates.leafLeft.visible = !HIDE_GATE_LEAVES;
  gateHouse.gates.leafRight.visible = !HIDE_GATE_LEAVES;
  castle.add(gateHouse.group);

  // Royal interior (Crimson Hall) BEHIND the gate (Vlad msg 2244). Built at
  // castle-local +Z so the camera sees it through the arch once the leaves
  // swing open; the closed opaque leaves hide it during BETTING_OPEN.
  const throneRoom = buildThroneRoom();
  throneRoom.position.set(0, 0, 2.0);
  castle.add(throneRoom);

  // Vlad msg 1857/1860 «убрать порожек»: the wide darker plinth at the
  // castle base read as a horizontal ledge/sill between the brick walls
  // and the sand path. Removed — the curtain walls + gatehouse now sit
  // directly on the ground plane without a wider footing slab.

  // Gate animation state
  let gateState = 0;
  let gateTarget = 0;
  function applyGate() {
    const swing = SWING_RAD * gateState;
    gateHouse.gates.leafLeft.rotation.y = -swing;
    gateHouse.gates.leafRight.rotation.y = swing;
  }

  return {
    group: castle,
    setGate(v: number) {
      gateState = gateTarget = Math.max(0, Math.min(1, v));
      applyGate();
    },
    setGateTarget(v: number) {
      gateTarget = Math.max(0, Math.min(1, v));
    },
    tick(dt: number) {
      if (Math.abs(gateState - gateTarget) > 0.001) {
        const k = 1 - Math.exp(-dt * 2.4);
        gateState += (gateTarget - gateState) * k;
        applyGate();
      }
    },
    getGate() {
      return gateState;
    },
    dispose() {
      // Best-effort: dispose all owned geometries/materials/textures.
      castle.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const m = o as THREE.Mesh;
          m.geometry.dispose();
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats) (mat as THREE.Material).dispose();
        }
      });
      stoneTx.dispose();
      stoneTxFine.dispose();
      stoneTxBase.dispose();
      tileTx.dispose();
      oakTx.dispose();
      flagTxAsset.dispose();
    },
  };
}
