# Tactical map renderer traceability

Branch `feat/tactical-renderer`, cut from `main` at `731da99ba268b98dc1db07eb28a5327daa50bf66`. The owner asked for it to be merged into `main` on 2026-12-25.

## Baseline (T0)

| Measure | Value |
|---|---|
| Node | 22.24.0 |
| Client typecheck | Pass |
| Map tests (`client/src/components/rpg/map`) | 4 files, 66 tests, all passing |
| Main JS entry | 1,553.06 kB, 403.81 kB gzip |
| Main CSS | 194.60 kB, 34.35 kB gzip |
| Main JS budget (R-MAP: baseline + 10 kB) | 413.81 kB gzip |

## Decisions made during the work

| ID | Decision | Reason |
|---|---|---|
| T0-1 | Dependencies are installed with `npm ci --ignore-scripts` in this environment | The native module's header download is blocked here; `better-sqlite3` still loads |
| T0-2 | No `pixi.js/unsafe-eval` import | The server sends no Content-Security-Policy |
| T0-3 | Theme is read from `document.documentElement.dataset.theme` | That is where the campaign preferences already write it |
| T0-4 | Each brief is a file generated from the owner's spec, with rule cards copied verbatim | Avoids transcription errors |
| T1-1 | `fitCamera` keeps today's behaviour of no 0.05 lower limit | "Keep today's maths exactly" outranks the general clamp; it only matters for enormous maps |
| T1-2 | Explored cells are drawn only by the fog layer, never by the terrain layer | Keeps terrain art and explored cells structurally apart (R-MAP-01) |
| T1-3 | Token labels use a constant 12 CSS px font | The spec does not give a size |
| T1-4 | Generated textures are rebuilt after a WebGL context is restored | Their contents are lost with the context |
| T4-1 | Default friendly ring `#5cbcf7`, hostile ring `#ff857d`, token casing `#000000` | The starting palette missed 3:1 on some terrain colours |
| T6-1 | Pixi runs with `manageImports: false` and its system ticker stopped | Otherwise it adds a focusable button on touch devices and requests frames forever |
| T6-2 | Hiding, pausing or losing the context finishes running motion at once | R-MAP-09 table, "Tab hidden during motion" |
| T7-1 | Visible cells beyond the 6-cell glow stay at the 12% edge dimming | Avoids a visible step at the radius |
| T11-1 | All styling is in `client/src/styles.css`; `campaignMaps.css` is imported nowhere, so it was left alone | Rules there never reach the app (existing issue) |
| T11-2 | The Confirm/Cancel bar is sticky at the bottom of the viewport | It follows the collapsed details in the DOM and was off screen; sticky keeps focus order |
| T10-1 | The 2D renderer draws at 640x360 until the canvas first has a real size | An existing test needs it in jsdom; Pixi always pauses at zero size |
| T12-1 | A present cell's 1px grid line is centred on the edge it shares with an absent cell, so half a pixel of tint falls on the absent side | It reveals nothing beyond the present cell itself; the E2E check covers the inner 38x38 pixels of each absent cell |
| T14-1 | A new frame that arrives while the map is hidden is drawn once, at once, instead of waiting for the map to be shown | G1 found the old picture was painted for one frame on return. R-MAP-01 outranks R-MAP-10's "stop drawing when hidden"; idle time, camera and cursor changes still draw nothing while hidden |
| T14-2 | A name label that would cover another token goes above its own token, or under the other discs | G2 found labels across other tokens' rings; R-MAP-07 says "below", which still holds whenever there is room |
| T14-3 | The controlled token's pale ring is at least 14 CSS px across | G2 could not find the player's token on a fitted 64x64 map |
| T14-4 | Monograms are hidden under 4 CSS px, and a label that is a single number follows the one-word rule ("7" gives "7", "123" gives "12") | Unreadable at that size; the integer rule read literally would turn "7" into "77" |
| T14-5 | Pixi's in-memory text measurement cache may keep a departed token's text | No public way to clear it in 8.24; it is never drawn, never in the DOM and is capped at 1,000 entries |
| T14-6 | The 2D fallback keeps its original look and draws synchronously on each change | D-2 makes the existing drawing the fallback, so G2's comments on its look (F7) are left to the owner |
| T14-7 | The lit wall edge is drawn along every upper rim that faces a visible non-wall | Reading of "lit top edge" as the block's upper rim |
| T14-8 | The selected cell is the one under the pointer when it goes down, and focusing the map no longer scrolls the page | G2 found that clicking a partly scrolled map previewed a different cell; the same call is in the original code |
| T14-9 | When a preview appears, the page scrolls just enough to show the destination above the Confirm bar | The sticky bar could cover the cell it asks about |
| T14-10 | Every 2D draw reassigns the canvas size, as the original did | It resets the context, so nothing from an earlier picture (such as line width) affects the next |
| T14-11 | A projection arriving in the same commit as the map being shown costs two Pixi draws, both of the new picture | Resuming first would briefly show the old one |
| T14-12 | Clearance for the Confirm bar is a scroll margin on the map's contents, not scroll padding on the page | Padding also applied to the bar's own buttons, so focusing Confirm by keyboard made the page jump |
| T14-13 | In combat, on the Map tab, in windows under 1,200px high, the page scrolls instead of the map pane, so the composer sits below the map | The pane was 36px high at 1280x720 (also in the original), which made G2 impossible to pass. Other tabs are unchanged. This is a play-page layout change |
| T14-14 | The clearance for the Confirm bar follows its measured height | CI, whose fonts are wider, showed the bar wrapping onto another line on phones and covering the destination by 13px |

## Rules, tests and screenshots

Unit tests are beside the source in `client/src/components/rpg/map`. "E2E" is `e2e/tests/tactical-map-renderer.spec.ts`. Every example (E1, E2, E3) has a passing test whose name contains its ID. Screenshot names are `<viewport>-<scene>.png`, for 1440x1000, 1280x720 and 390x844; write them with `TACTICAL_SHOTS_DIR=<dir> npx playwright test e2e/tests/tactical-map-renderer.spec.ts -g screenshot`.

| Rule | Tests | Screenshots |
|---|---|---|
| R-MAP-01 Information boundary | `render/frame.test.ts`, `render/motion.test.ts`, `render/canvas2d.test.ts`, `render/pixi/*.test.ts`, lifecycle, E2E | `terrains` |
| R-MAP-02 One canvas, one renderer | `TacticalMapCanvas.lifecycle.test.tsx`, E2E | - |
| R-MAP-03 Choosing and losing a renderer | `render/select.test.ts`, `render/pixi/index.test.ts`, lifecycle, E2E | `2d`, `2d-path` |
| R-MAP-04 Camera | `render/camera.test.ts`, lifecycle, `TacticalMapCanvas.test.tsx`, E2E | `exploration-100` |
| R-MAP-05 Terrain | `render/frame.test.ts`, `render/pixi/terrain.test.ts` | `terrains`, `terrains-grey` |
| R-MAP-06 Fog | `render/frame.test.ts`, `render/pixi/fog.test.ts` | `exploration`, `contrast` |
| R-MAP-07 Tokens | `render/frame.test.ts`, `render/theme.test.ts`, `render/pixi/tokens.test.ts` | `combat`, `combat-grey` |
| R-MAP-08 Overlays | `render/frame.test.ts`, `render/pixi/overlays.test.ts` | `path`, `preview-*` |
| R-MAP-09 Movement animation | `render/motion.test.ts`, `render/pixi/index.test.ts`, lifecycle, E2E | `move-middle`, `move-reduced-end` |
| R-MAP-10 Render on demand | `render/pixi/scheduler.test.ts`, `render/pixi/index.test.ts`, E2E | - |
| R-MAP-11 Size | `render/camera.test.ts`, lifecycle, E2E | all |
| R-MAP-12 Accessibility | `TacticalMapTextTable.test.tsx`, lifecycle, E2E | - |

## Budgets

Measured on two cores with software WebGL (SwiftShader) in headless Chromium.

| Measure | Budget | Result |
|---|---|---|
| Growth of the main JS entry | 10 kB gzip | 4.2 kB (408.03 kB) |
| Lazy Pixi code the browser loads | 200 kB gzip | 147 kB |
| Pan draw, 64x64 cells and 64 tokens, p95 of 200 | 16 ms | 0.8 to 1.3 ms |
| Full frame rebuild, worst of 10 | 150 ms | 77.5 ms |

Not budgeted: the first draw after load takes about 195 ms, and a one-tile change on the 64x64 map takes about 230 ms from click to drawn, most of it React and the 4,096-row text table.

## Gates

| Gate | Result |
|---|---|
| G1 Conformance | Pass on the third run. Earlier runs found old pictures reappearing after the map was hidden (Pixi and 2D) and 2D line width carried between pictures |
| G2 Visual | Every rubric line passes. One known side effect, below |
| G3 Production path | Pass, including blocked Pixi files and WebGL disabled |

**Known side effect (T14-13).** In combat, in windows under 1,200px high, the composer now sits below the map. Scrolling down with the mouse wheel over the map zooms it (R-MAP-04) instead of moving on to the composer. Scrolling with the pointer outside the map, or moving by keyboard, works. A possible follow-up is to zoom with the wheel only after the map has been clicked, which would change R-MAP-04.

## Existing problems noticed, not changed

- `campaignMaps.css` is imported nowhere.
- Focus falls to the page body after Cancel or Confirm, and the 15-second refresh clears an open preview (`TacticalMapPanel.tsx`).
- "End turn" is black on black in the contrast theme.
- Two `scripts` tests (Sintermark world) already fail on `main`.
