# Park reshape — expand the descent flanks, drop the start lawn (Vlad msg 2105)

> **STATUS 2026-05-30 — IMPLEMENTED + DEPLOYED (live, health 200).** Mockup confirmed (TG 2109/2110,
> all-angles montage 2112/2113). Vlad msg 2114 «разрывов быть не должно» + 2115 «покажи спереди начало
> языка». Implemented in `buildDescentPark`: OUTER 52→94, DROP_OUT 5→8, BOTH flanks `grassDk` (red
> removed), finish lawn `CircleGeometry` 42→92 + conifer ring r74. Start grass (`makeGround`) widened
> ±95→±102 and extended z18→30 to overlap the wider meadow. First deploy still showed a left sky-wedge
> (rectangular start grass at Y[−46,−25] vs the curved meadow sinking to Y −54/−70) → added a SOLID wide
> green UNDERLAY following the whole descent at `centerline.y − DROP_OUT − 9`, span ±(OUTER+12), no track
> corridor: any seam now shows green, not sky. Re-verified live (`.tmp/reshape_finish2.png` От финиша =
> gaps gone; `.tmp/reshape_transition2.png` castle junction continuous; `.tmp/reshape_front2.png` finish
> front). Sent TG 2116–2118. Display-only, no sim/golden/backend change. Faint flat-shading facet seams
> remain (not sky-gaps). Awaiting Vlad's final word on tone/width.
>
> **STATUS 2026-05-30 — msg 2119 DONE + DEPLOYED + verified.** «пусть ручей пересекает всю зону
> парка поперёк и деревьев добавь с левой стороны трека тоже.» Two display-only edits in
> `buildDescentPark`: (1) **Trees both sides** — the scatter loop's `const side = i%2===0?1:-1`
> inside an `i+=2` loop meant i was always even ⇒ all trees on side +1 only; replaced with
> `for (const side of [1,-1])` (per-side `rand()<0.22` skip, offset 14–64) ⇒ symmetric conifers/
> bushes on BOTH flanks. (2) **Transverse brook** — new `TubeGeometry` (r 1.5, waterMat 0x2f7fb0)
> at centreline `bi = floor(N*0.16)` (upper-open meadow, track heads mostly +z there so the
> perpendicular reads as across-X), `W = OUTER+8` each side ⇒ ~205-unit full-width crossing ⊥ the
> track, gentle sin meander. **Key fix:** the brook spans a wide Z-range over which the meadow
> descends, so a single `cb`-point surf estimate buried half / floated half (1st deploy looked
> fragmented) → `surfAt(wx,wz)` samples the REAL meadow height from the NEAREST centreline node
> (matches flank `groundY`) so it rides the surface continuously and dips under the track centre
> (culvert). Live-verified: brook x[-102,102] (zspan 15 one round, 100 another — always ⊥track,
> on-screen angle follows local curve); hero shot = brook crossing + ducking under track + trees
> both sides. Sent TG 2121–2123 + offered to pin it always-horizontal if the seed-varying angle
> bothers him. tsc+build clean, no sim/golden/backend change.
>
> **Vlad msg 2108 (the precise spec — supersedes/clarifies 2105):** «красный нужно убрать, а синий
> расширить по всей ширине зелёного. Жёлтый расширить так же по всей ширине зелёного.» This also
> disambiguates 2105: "красный = левую (remove)", "синий = правую (widen)". So:
> - 🟥 RED flank (side **+1**, `grass 0x4a7a3a`, lighter) → **remove** (fold into the wide meadow).
> - 🟦 BLUE flank (side **−1**, `grassDk 0x3c6b30`, darker) → **widen to the full width of the green**
>   (both sides of the track). Green slab outer edge ≈ X±94 (planes 85 wide @ X±52) → `OUTER 52 → ~94`.
> - 🟨 YELLOW finish lawn → **widen to the green width** too (`CircleGeometry` radius 42 → ~92, or scale ≈2.2).
> - 🟩 GREEN start slab → **KEEP** (it is the width reference, NOT removed — "левую" was the red flank).
>
> **Mockup interpretation (shown to Vlad):** unify both flanks to grassDk + widen both (SC≈1.95) so the
> descent is ONE broad dark-green meadow spanning the green's full width; lawn scaled ×2.2; slab kept.
> Flagged the one residual ambiguity to him: merge-into-one-meadow (what I showed) vs literally drop the
> red side so the park is one-sided.

## Vlad msg 2105 (annotated my bird's-eye overview)
"проанализируй необходимые изменения. Правую область парка нужно расширить до границ указанных
на изображении, а левую убрать." Red annotations: «расширь вбок» (top), «расширь до зоны
обозначенной красной линией» (bottom-right), «убери этот элемент» (arrow, right-centre).

## What the park actually is (ground-truthed from the live scene)
Three independent pieces:
1. **Start grass planes** — TWO `PlaneGeometry` 85×56, colour `0x4a7a3a`, at world X=−52 and X=+52,
   Z∈[−38,18] (around the castle/start). Built at **scene-init** (deterministic), NOT in courseReady.
   These are the 🟩 GREEN "left area" in the overview. = «левую убрать».
2. **Descent flanks** — `buildDescentPark` (Race3D.tsx ~2488), per-round, in courseReady. For each
   `side∈{+1,−1}` lays a grass ribbon from `INNER=5.5` to `OUTER=52` perpendicular to the SHIFTED
   centreline, `groundY` drops `DROP_IN=1.8`→`DROP_OUT=5.0` across the width.
   - side **+1** = `grass 0x4a7a3a` (lighter) → 🟥 RED in the coded shot = LOWER/right flank → «расширь до зоны».
   - side **−1** = `grassDk 0x3c6b30` (darker) → 🟦 BLUE = UPPER/far flank → «расширь вбок».
   - Plus scattered conifers/bushes (offset 13–39) and the finish lawn.
3. **Finish lawn** — `CircleGeometry(42)` at `(fin.x, fin.y−FINISH_DROP, fin.z)` = 🟨 YELLOW.

NB: there is NO `buildPark` function despite the comment — the green start slab is the two planes (#1).

## Planned changes (pending Vlad's confirm on "этот элемент")
- **Expand both flanks to a wide meadow:** raise `OUTER` 52 → ~120 (≈2.3×), keep `INNER`, keep the
  `groundY` slope profile (scale `DROP_OUT` proportionally so the far edge doesn't dip absurdly, or keep
  the drop and just widen). Re-scatter conifers across the wider band (offset range up to ~OUTER−10) so
  the new meadow isn't bare. One source for both flanks → symmetric widen is a one-line OUTER change.
- **Remove the start grass planes (#1):** delete the two 85×56 scene-init planes (the 🟩 left slab).
  Verify the castle still has its own base and doesn't read as floating; if it needs a small ground patch,
  keep a minimal footprint under the gate only.
- **"убери этот элемент":** TBD — awaiting Vlad's colour. Likely the RED flank's awkward kink/flap; if so,
  fold it into the flank-widen (clean the ribbon shape) rather than a separate deletion.

## Scope / fairness
Display-only. `buildDescentPark` + scene-init scenery are cosmetic; `Outcome.Finish`/`Checkpoints`,
settlement, sim/golden/backend untouched. Pure web change to Race3D.tsx. Verify in browser (BO + finale)
after deploy via the overview-capture recipe ([[marble_overview_capture]]).
