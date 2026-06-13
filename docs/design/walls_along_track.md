# Walls Along the Track — Approved Integration

Approved 2026-05-28 by Vlad (Telegram msg 1733). This doc covers HOW the
two approved bay designs ([fence](./fence.md), [hedge wall](./hedge_wall.md))
are placed alongside the running track in Race3D.tsx.

Implementation lives in `web/src/race/Race3D.tsx`:
- Bay builders: `buildApprovedFenceBay(length, orbColor)`,
  `buildApprovedHedgeBay(length, densityFactor)`
- Texture cache: `approvedWallTextures()`
- Placement pass: anonymous block after the collider loop in
  `buildCourseGroup()`

## Placement rules (msg 1711 → 1723 → 1728)

1. **Continuous run per side.** Walls form one unbroken line on each
   side of the track from the end of the horn to the finish. No
   per-segment bays, no facet-aligned seams — bays are placed by walking
   the centerline by arc length, end-to-end.

2. **Minimum bay count covering full length.** Target nominal bay length
   is 4.4 m; the actual length is `remaining / round(remaining / 4.4)`
   so the final bay absorbs any leftover. Result: the smallest possible
   bay count that covers the run with no gaps.

3. **Bays parallel to the track.** Each bay's local X axis is the 3D
   tangent at its midpoint along the centerline. On curves the bays
   step around the curve in small angular increments; the small gaps
   that this introduces at outer-curve seams are imperceptible at the
   chosen 4.4 m bay length.

4. **Bays slope with their segment.** The local Y axis is `worldUp`
   Gram-Schmidt-projected perpendicular to the tangent — so on a
   descending slope the wall leans with the track, on a flat segment
   it stands vertical. The local Z (depth) axis is `T × U` (left of
   travel); the right-of-travel side uses a `-Rleft` offset.

5. **Deterministic variant alternation.** Variant (fence vs hedge) is
   chosen by `((bayIdx * 2654435769) >>> 0) & 1`. Same seed ⇒ same
   layout for every viewer; alternation reads as random but is
   reproducible.

## Algorithm

```text
hornLen   = Σ length(c) over floor boxes with half[0] >= 9
cum       = cumulative arc-length table over course.centerline
totalLen  = cum[end]
startS    = min(hornLen + 0.5, totalLen)
remaining = totalLen - startS
nBays     = max(1, round(remaining / 4.4))
bayLen    = remaining / nBays

for i in 0..nBays-1:
    sMid       = startS + (i + 0.5) * bayLen
    (p, T)     = sampleAt(sMid)            # 3D position + 3D tangent
    U          = (worldUp - (worldUp · T) * T).normalize()
    Rleft      = (T × U).normalize()
    rot        = makeBasis(T, U, Rleft)

    for side in {+1, -1}:
        bayIdx += 1
        hash = (bayIdx * 2654435769) >>> 0
        bay  = (hash & 1) == 0 ? buildApprovedFenceBay(bayLen, ...)
                               : buildApprovedHedgeBay(bayLen, density)
        bay.position = p − side * Rleft * (trackHalfWidth + 0.45)
                          − U * 0.3                       # plinth at slope
        bay.quaternion.setFromRotationMatrix(rot)
        group.add(bay)
```

`sampleAt(s)` linearly interpolates between centerline vertices to
produce `(p, T)` where T is the full 3D tangent (slope included).

## Why these choices

- **Walking the centerline, not the colliders.** Each turn is built
  as ~8 facets with slightly different tangents; placing a bay per
  facet produced ~60 bays with visible angle kinks at each seam. The
  centerline pass treats the track as one smooth curve and lays one
  long row of bays.
- **Same rotation for both sides.** Bay geometry is symmetric in Z
  (BoxGeometry textures + DoubleSide leaf sprites), so the same
  quaternion works on left and right; only position differs by sign.
- **Gram-Schmidt over double cross-product.** Initial attempt used
  `U = R × T` and produced an inverted Y (walls upside-down,
  effectively invisible). Gram-Schmidt is unambiguous about which
  side of the slope the wall's "up" lands on.
- **bayLen ≈ 4.4 m.** Roughly matches one bay of the approved hedge
  reference and ~half of an approved fence bay (3-pillar fragment is
  ~8.8 m). At 4.4 m the bay reads as a single coherent piece without
  feeling tiny, and tight seams hide the inevitable angle change at
  curve segments.

## Sprite density management

`buildApprovedHedgeBay` accepts a `densityFactor` that scales the
leaf-sprite count down on shorter bays. The placement pass uses:

- bayLen < 3 m → factor 0.6
- bayLen < 5 m → factor 0.85
- otherwise   → factor 1.0

Total per-scene sprite count: roughly `nBays * panelArea * 90 * factor`,
i.e. a few thousand sprites total for a typical 8-bay-per-side track —
well under the budget.

## Approved

- msg 1711 — initial integration request (both walls, both sides,
  random alternation).
- msg 1717 — left-handed basis bug caused per-side mis-rotation.
- msg 1723 — continuous run requirement, no per-collider bays.
- msg 1728 — walls must follow segment slope.
- msg 1733 — final approval: "так лучше запиши".
