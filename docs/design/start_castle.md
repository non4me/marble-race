# Start-of-track castle gate

**Status:** approved 2026-05-28 (Vlad msg 1807). Drives `web/src/race/startCastle.ts`.

**Reference image:** Vlad msg 1761 — fairy-light Christmas decoration silhouette of a three-towered castle gate with red conical roofs. Used as a *sketch* defining proportions only; the production model targets a realistic medieval gatehouse, not the LED-decoration aesthetic.

**Iteration log:**

| Round | Msg | Change |
|------:|-----|--------|
| v1 | 1761/1763 | First pass — fairy-light glittery emissive surfaces, single arched opening, snowflake backdrop. Vlad: «грубая модель... больше похоже на реальный замок... двустворчатые ворота которые будут открываться». |
| v2 | 1781 | Realistic masonry rework: procedural stone-block walls, clay tile roofs, oak + iron double-leaf gates that swing open. |
| v2.1 | 1789 | Flags changed to black/white chequered (race-finish-flag style). Voussoirs collapsed from disjoint boxes to a continuous wedge ring. Centre tower elevated atop the gatehouse so the passage behind the gate is hollow (sky visible when gates open). |
| v2.2 | 1795 | Opening switched from elliptical Bezier to true semicircle; voussoir inner edge now hugs the opening contour exactly. Carved Romanesque chevron on each ordinary voussoir + 6-petal rosette on the keystone. |
| v2.3 | 1801 | Door leaves reshaped: ExtrudeGeometry with rectangular lower half and arch-matching curved upper half so each leaf fills exactly its half of the opening. |

## Silhouette and proportions

Three masonry towers + curtain walls + central gatehouse forming a fortified entrance. The centre tower is the tallest and sits **atop** the gatehouse (the gate passage runs underneath the centre tower's body).

```
                 ┌─┐               ┌─┐                ┌─┐
                ╱   ╲             ╱   ╲              ╱   ╲      red clay roofs
               ╱     ╲           ╱     ╲            ╱     ╲
              ┃#######┃         ┃#######┃          ┃#######┃   crenellated parapets
               ┃#####┃           ┃#####┃            ┃#####┃    arrow-slit body
                                    │
                                    ▼
                            ┌──────────────┐
                            │  CENTRE TWR  │       ← tallest tower body sits ABOVE
                            │  (above gate)│         the gatehouse so the passage
                            └──────────────┘         under the gate is hollow
        ┌──────┐    ┌──────┐    ┌─────┐    ┌──────┐    ┌──────┐
        │      │    │      │    │     │    │      │    │      │
        │ TWR  │    │CWALL │    │ARCH │    │CWALL │    │ TWR  │
        │ LEFT │    │      │    │GATE │    │      │    │RIGHT │
        └──────┘    └──────┘    └─────┘    └──────┘    └──────┘
                                ┌─────┐
                                │ ▌▐ │     ← double-leaf oak gates,
                                │ ▌▐ │       curved tops following arch
                                └─────┘
```

Approximate world-unit dimensions (Three.js units ≈ metres):

| Element | x (centre) | width | height | depth |
|---|---|---|---|---|
| Left tower (round) | −12.5 | dia 3.6 | 7.4 + 4.4 roof | — |
| Centre tower (round, above gate) | 0 | dia 4.6 | body from y≈9 → y=15 + 6.0 roof | — |
| Right tower (round) | +12.5 | dia 4.0 | 8.8 + 5.2 roof | — |
| Gatehouse (rectangular block) | 0 | 9.2 | 9.4 | 3.4 |
| Curtain wall (×2) | ±~9 | 6.1 ea | 6.0 | 1.6 |
| Gate opening | 0 | 7.4 | 6.8 (springer at y=3.1, arch peak at y=6.8) | — |
| Base plinth | 0 | ≈31 | 0.45 | 5.2 |

The gate opening is a **true semicircle**: vertical jambs y ∈ [0, springer=3.1], semicircle radius R = ow/2 = 3.7 from y=3.1 to y=6.8.

## Materials

All materials are MeshStandardMaterial with procedural Canvas textures (no external assets). The aesthetic is medieval-keep — matte limestone, weathered clay tile, aged oak, blackened wrought iron. No emissive glitter.

### Stone (`stoneMasonryTexture()`)
- Running-bond coursing (every other row offset by half a block).
- Per-block tint variation 78–100 % so neighbouring stones read distinct.
- Soft 1.2 m rounded corners + top-edge highlight + bottom-edge shadow giving the impression of relief.
- 6–12 randomly-placed dark pits per block (weathering).
- Vertical streak overlays simulating water-staining down the wall faces.
- Three variants in use: main wall (10 × 22), fine detail (8 × 14), base course (14 × 4).

### Clay tile roof (`clayTileTexture()`)
- Overlapping tongue-shaped tiles in offset rows.
- Per-tile tint 78–113 % over a terracotta base (186, 64, 48).
- Upper-edge highlight + 4-pixel-tall bottom-edge shadow simulating row overlap.
- Per-tile pitting for weathering.

### Oak plank (`oakPlankTexture()`)
- 9 vertical planks, each individually tinted within 85–113 % of a warm aged-oak base.
- Per-plank wavy grain lines (sinusoidal Bezier per stroke) with 30 fibres per plank.
- ~50 % chance of a knot per plank.
- Dark vertical gap between planks (the join) + faint highlight on the leading edge.

### Iron (`matIron`, `matIronStud`)
- Solid `MeshStandardMaterial` colour 0x2a2622, metalness 0.75, roughness 0.55 for straps + bands.
- Studs: darker 0x1b1815, metalness 0.9, roughness 0.4 — hemispheres.

### Finial (`matFinial`)
- Light pewter (0xc7ccd6) metalness 0.85 for spire balls and capping.

### Flag (`flagTex()` — msg 1789)
- 8 × 6 chequered black/white pattern (race-finish-flag style).
- Subtle dirt outline.
- DoubleSide so the back is visible from inside.

## Towers

Each tower is a round drum with:
1. **Talus** (sloped widening base) — only for towers that sit on the ground. Centre tower skips the talus since it sits on the gatehouse parapet.
2. **String course** — thin horizontal moulding above the talus.
3. **Body** — cylinder, top 97 % of bottom radius (slight inward batter).
4. **Arrow slits** — narrow vertical openings on N/E/S/W of each archery floor. Material is dark + emissive amber so they glow warm from inside.
5. **Corbel course** — 16 overhanging brackets just below the parapet (poor-man's machicolation).
6. **Parapet string course + crenellated parapet** — 14 merlons per tower.
7. **Conical roof** — clay tile, slightly oversized base (1.08× tower radius).
8. **Spire + ball finial + chequered pennant**.

## Curtain walls

Rectangular boxes spanning gatehouse-outer-edge → tower-inner-edge (NOT centred between towers, so they don't intrude into the gate opening). Each wall has:
- Talus base, body, top string course, corbel course, crenellated parapet.
- Arrow slits along both faces (back face too, for 3/4-angle views).

## Gatehouse

The gatehouse is the rectangular tower block straddling the gate opening, with the centre tower seated on its roof.

- **Frame** — ExtrudeGeometry from a Shape outer-rectangle minus arched-opening hole. Stone texture tiled.
- **Crenellated parapet** + **corbel course** across the top.
- **Voussoir arch** — 11 wedge-shaped stones (`ExtrudeGeometry`) hugging the opening's inner curve. Each wedge spans π/11 radians. Per-stone tint variation; keystone slightly lighter + extended outward.
- **Carved ornament:**
  - 10 ordinary voussoirs each carry a Romanesque chevron (diamond outline with a smaller diamond hole, beveled).
  - Keystone carries a 6-petal rosette with a central circular hole, beveled.
- **Murder-hole grille indicator** — 5 vertical + 3 horizontal iron bars inside the tunnel above the doors, signalling the inner defence.
- **Torches** — wrought-iron bracket + pole + basket on each side of the gate exterior, with a point light + additive billboard for the flame. Flame flickers via render-loop noise.

## Double-leaf gates (msg 1801)

Two pivoting oak leaves filling exactly their half of the opening.

- **Shape:** ExtrudeGeometry from a Shape that's rectangular y ∈ [0, springer] and traces a quarter-arch above. Left leaf carries the right quarter of the arch curve (its upper-inner edge), right leaf mirrors. When closed they meet at the keystone axis (world x = 0).
- **Hinge:** each leaf pivots around its outer jamb edge (world x = ±ow/2, local origin). Local +Y rotation swings the leaf outward in front of the wall.
- **Plank thickness:** 0.22 m (extruded depth).
- **Iron straps:** three horizontal straps across the lower rectangular portion at y = 0.22·springer, 0.55·springer, 0.86·springer. Each strap carries 7 hemispherical studs.
- **Hinge straps:** wrapping the outer jamb edge at the same three heights.
- **Arc band:** one curved TubeGeometry iron band following the arch curve on the upper half of each leaf.
- **Ring handle:** a TorusGeometry ring near the meeting line, mid-jamb height.

### Animation

Gate state goes from 0 (closed) to 1 (fully open). Each leaf rotates around its local Y by ± (π · 0.45 · state) ≈ 81° at full open. The render loop eases gateState toward gateTarget with `(1 − exp(−dt · 2.4))` exponential easing — settle time ≈ 1.5 s.

API on the integration module (`window.__castle` in the preview HTML; `StartCastle` instance methods in the TS module):
- `openGates()` — start swing-out animation.
- `closeGates()` — start swing-in.
- `setGate(0..1)` — snap to a specific state (used by tests / camera capture).

## Lighting

- **HemisphereLight** (0x9ab4d8 / 0x2c2418, 0.65) — cool sky / warm ground bounce.
- **DirectionalLight moon** (0xb8c8ff, 0.95, position −18, 28, 14) — casts shadows. ShadowMap 2048².
- **DirectionalLight key** (0xffb86a, 0.35, position 12, 14, 22) — warm front-right fill simulating distant torchlight.
- **PointLight ×2** (0xffa648, ~1.6 intensity, decay 1.8) — practical torches flanking the gate. Flicker via render-loop modulation `1.4 + 0.18 sin(11t + 0.7x) + small noise`.
- **Additive billboard flames** scale-pulse to match the torch flicker.

## Round flow with the castle (msg 1807 — pending implementation)

1. **BETTING_OPEN** — gates closed. Drum visible at top is REMOVED in the new flow; player just sees the castle silhouette behind the track.
2. **BETTING_CLOSED entry** — gates begin to swing open.
3. After gates open, marbles roll out **one-by-one in random order** from inside the castle, through the open gates, onto the track, into their start positions.
4. **RACING** begins exactly **3 s after the last marble** has settled into its start position.

This replaces the prior drum-shake-and-release sequence. Server-side `MARBLE_BETTING_CLOSED_SEC` will be retimed to (gate-open ≈ 1.5 s) + (release stagger × N marbles) + (settle ≈ 0.5 s) + (3 s buffer) ≈ 14 s for 8 marbles at 1.15 s stagger.

The finale podium scene (FINALE_PODIUM camera state) is also removed per msg 1807; the post-race view stays on the finish area with the standings overlay only.

## Source-of-truth files

- **Preview HTML:** `/tmp/start_castle_preview_v2.html` (standalone, served via `python3 -m http.server 8766` from `/tmp`; loads local `three.module.js` + `three.core.js`).
- **Production module:** `web/src/race/startCastle.ts` (to be created).
- **Animation hooks:** `web/src/race/Race3D.tsx` (gate open/close synced with state machine).
- **Server timing:** `internal/round/scheduler.go` defaults + `deploy/docker-compose.castle.yml` `MARBLE_BETTING_CLOSED_SEC` env.
