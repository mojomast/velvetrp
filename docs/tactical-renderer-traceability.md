# Tactical map renderer traceability

Branch `feat/tactical-renderer`, cut from `main` at `731da99ba268b98dc1db07eb28a5327daa50bf66`. Local only.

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
