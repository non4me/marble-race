# Decorative Fence — Approved Design

Approved 2026-05-27 by Vlad (Telegram msg 1683). Used as the side decoration
along the marble race track. Reference image: 1779910312828 (msg 1655).

The dashboard Spec service was unreachable at the time of approval
(memory-api container not running on Castle, only memory-opensearch +
memory-neo4j). This file is the authoritative design record until the
spec service is restored and this entry can be migrated to it.

Preview source: `/tmp/fence_preview.html` (Three.js).
Multi-angle screenshots: `.tmp-verify/fence-angle{1..6}-*.png`.

## Composition

Repeated module of **pillar → stone panel → pillar**. Each pillar
carries a coloured glass orb cradled in wrought-iron straps.

```
   ▲orb    ▲orb    ▲orb
   ▣       ▣       ▣           ← brick capstones
   █  ░░░  █  ░░░  █           ← brick pillars / flagstone panels
   █  ░░░  █  ░░░  █             with wrought-iron filigree above panels
   ▭▭▭▭▭▭▭▭▭▭▭▭▭▭▭▭             ← concrete plinth (full-length)
```

## Materials

| Element | Material | Notes |
|---------|----------|-------|
| Pillar body | `MeshStandardMaterial` + procedural brick `CanvasTexture` (512×1024) | Reddish-brown clay-fired bricks with per-brick hue variation, mortar gaps, dirt streaks. Repeat = `(1.0, 2.5)` over pillar. |
| Pillar capstone | `MeshStandardMaterial` color `0x8a6850` | Slightly oversize (+0.15 each side) flat box, 0.12 high. |
| Stone panel | `MeshStandardMaterial` + procedural flagstone `CanvasTexture` (1024×700) | 130 irregular convex polygons in 8-colour beige/tan palette, dark mortar background, per-stone speckle + outline. Each panel clones the texture with random `offset` so panels don't repeat visibly. |
| Concrete plinth | `MeshStandardMaterial` color `0x9a9a92`, roughness 0.95 | Runs the full length of the fragment, +0.3 deeper than panels. |
| Wrought-iron filigree | `MeshStandardMaterial` color `0x111014`, metalness 0.7, roughness 0.45 | Shared `ironMat` re-used by the orb cradles. |
| Glass orb | `MeshPhysicalMaterial` transmission 0.92, IOR 1.5, thickness 0.35, attenuationDistance 1.4, clearcoat 1.0, roughness 0.04, emissiveIntensity 0.12 | Vivid jewel-tone palette. SphereGeometry 0.26 radius, 64×48 segments. |

## Dimensions

```
pillarW = 0.8    pillarD = 0.8    pillarH = 2.8
panelW  = 3.2    panelD  = 0.4    panelH  = 2.0
baseH   = 0.25                    ironH   = 0.55   (filigree band above panel)
orbR    = 0.26                    orb gap = 0.06   (above capstone)
```

A 3-pillar / 2-panel fragment spans `panelW*2 + pillarW*3 + 0.4 ≈ 8.8` units
in X and reads as one repeatable bay.

## Wrought-iron filigree (`buildIronTop`)

For each stone panel: a band of height `ironH` (0.55) sitting on top of
the panel and centered on it. The band is composed of:

- Bottom rail: `BoxGeometry(width, 0.05, 0.06)` at y=0.
- Top rail: same geometry at y=`height`.
- Balusters: thin vertical bars (`0.03 × height × 0.04`), spaced
  `~max(3, round(width / 0.35))` across.
- S-scrolls: two `TorusGeometry` arcs per baluster (`radius = height*0.22`,
  thetaLength = `1.3π`), one rotated +π/2 + 0.15 at y=0.35h, one
  rotated −π/2 − 0.15 at y=0.65h.
- Spikes: `ConeGeometry(0.04, 0.18, 6)` on every other baluster at
  y=`height + 0.09`.

## Glass orbs (`addGlassOrb`, msg 1668)

One vivid jewel-tone orb per pillar, palette cycles per orb in build order:

| # | Color hex | Name |
|---|-----------|------|
| 0 | `0xe23a4d` | Ruby red |
| 1 | `0x2a6dff` | Cobalt blue |
| 2 | `0x2bc46a` | Emerald green |

Positioned at `(pillar.x, baseH + pillarH + 0.32, 0)`. The capstone is at
`y = baseH + pillarH + 0.06`; the orb floats 0.26 (orb radius) above it.

A `PMREMGenerator`-baked equirectangular sky/horizon/ground gradient is
assigned to `scene.environment` so the glass picks up sky/sun highlights
instead of reading flat. Renderer tone mapping is ACES Filmic, exposure 1.1,
output color space sRGB.

## Wrought-iron orb cradle (`addOrbCradle`, msg 1677)

Each orb is held by a wrought-iron cradle in the same `ironMat` as the
filigree, matching the fence aesthetic.

- **Base ring**: `TorusGeometry(orbR * 0.82, 0.028, 8, 32)`, lying flat at
  y = `−orbR * 0.45` (cradling the bottom hemisphere).
- **4 vertical half-arcs**: `TorusGeometry(orbR * 1.02, 0.022, 6, 20, π)`,
  each in a vertical plane through the orb center, distributed at 45°,
  135°, 225°, 315° around the vertical axis. Each arc spans the bottom
  ring to the top finial.
- **Top finial ring**: `TorusGeometry(orbR * 0.16, 0.025, 6, 20)` flat at
  y = `orbR + 0.02`.
- **Tiny spike**: `ConeGeometry(0.025, 0.1, 8)` at y = `orbR + 0.1`.

## Approved

- msg 1660 ("в общем не плохо") — fragment (brick + stone + iron + base).
- msg 1668 → 1670 — glass orbs added.
- msg 1677 → 1683 ("да отлично - запиши в спеку характеристики забора - я
  его одобряю") — iron orb cradles added; full design approved.

## Integration plan (out of scope for this doc)

The fence currently lives in `/tmp/fence_preview.html` as a Three.js
preview. Next deploy step is to port it into `web/src/race/Race3D.tsx`
as `buildFenceFragment(course, side)` returning a `THREE.Group`,
positioned alongside the horn and main course, with bay count derived
from the course length.
