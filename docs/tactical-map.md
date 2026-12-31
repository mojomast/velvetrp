# Tactical map foundations

Tactical maps are an authoritative persisted vertical spanning shared contracts, deterministic server generation, SQLite state, trusted-local HTTP, client transport, and an accessible campaign-play renderer.

## Authority boundary

- The server owns complete tiles, topology, movement costs, difficult terrain, opacity, tokens, hidden state, legal paths, and reachable cells.
- A client receives only `TacticalMapProjection`: currently visible terrain, opaque `unknown` explored cells, explicitly revealed tokens, and server-computed path/reachability overlays.
- The renderer owns only pan, zoom, cursor, and selection. Selection callbacks are declarations of UI intent, not movement commands or legality decisions.
- Unexplored tiles are omitted. Explored but non-visible tiles deliberately lose terrain and rules fields. Hidden tokens are omitted unless the server explicitly reveals their IDs, and every cell in a token footprint must be visible.
- Reachable cells are intersected with visible cells. A path is omitted in full if any path cell is not visible, preventing overlays from becoming a topology side channel.

## Grid and rules

Maps use zero-based coordinates on a square grid fixed at five feet per cell. Token positions are the top-left cell of rectangular footprints.

The server map module provides:

- Deterministic eight-direction A* with stable tie-breaking.
- No diagonal corner cutting, including all cells occupied by a footprint.
- Destination-cell movement cost, with difficult terrain doubling cost.
- Budgeted Dijkstra reachability using the same movement policy.
- Five-foot Chebyshev distance.
- Corner-inclusive supercover rays, line of sight, and cover classification.

Callers supply occupied cells as a set of `"x,y"` keys when creatures or temporary effects block movement. Path and reachability results must be projected by the server rather than recomputed in the browser.

## Generation

`generateTacticalMap` supports `dungeon`, `cave`, `arena`, and `underwater`. The `underwater` layout is all open water (with rare stone islets) so the durable attack paths can apply the SRD underwater rules from the persisted terrain. Generation is deterministic for kind, seed, width, height, and algorithm version. Every result records the algorithm version, original seed, dimensions, and a SHA-256 hash over canonical generated content.

Changing an algorithm's output requires a new version identifier so saved provenance remains meaningful. Generated maps persist the exact seed, algorithm version, dimensions, canonical tiles, and hash. Every load regenerates and verifies that provenance before projection.

## Persistence and binding

- An active map is bound to exactly one campaign, attached session, and mode (`exploration` or `combat`). Combat maps additionally bind one active encounter. A partial unique index permits only one active map per session/mode while retained replaced maps preserve history.
- Authoritative tiles and provenance are map state. Tokens are separately persisted with actor/combatant bindings and per-token state revisions. The active map has a generation revision and aggregate token revision.
- Exploration cells are persisted per map and actor. Client projections are never persisted as source of truth.
- Preview records bind map, actor, token, destination, exact map/token revisions, combat authority revision, authoritative path, cost, and budget. D&D combat previews additionally persist the exact turn ID. Preview generation uses a consistent transaction. Move commands require that exact preview plus an idempotency key and both expected revisions.
- Immutable move commands preserve request and receipt evidence. Exact idempotent reuse returns the original receipt without moving again; changed reuse conflicts.

## Movement policy

- Exploration allows one explicit movement command of at most 60 feet. The server applies topology, footprint, occupancy, difficult-terrain, and corner-cutting rules and reveals line-of-sight cells within six cells after movement. There is no implicit movement, animation commit, or browser-side legality.
- Combat movement is fail-closed. A preview exists only when the map's encounter is active and the actor-bound token is the current active combatant. Velvet retains derived-speed-minus-round-ledger accounting.
- D&D movement uses only the exact open `combat_turn_economy_v60` allowance. A move atomically spends feet, updates position, advances the combat mutation revision, and persists its receipt without consuming an action or advancing the turn. Map regeneration does not refill that allowance, and stale or previous-turn previews reject. Dash, jumping, and special movement commands remain unsupported.
- D&D off-turn maps remain readable with zero movement. Exploration movement is blocked while the actor participates in active D&D combat, preventing the exploration budget from bypassing combat spending.
- Reachable and path overlays are computed by the server for the controlled actor token. They are filtered through the same role-safe visibility projection.

## HTTP and recovery

Four strict no-store operations provide GM generation, actor projection, movement preview, and movement command. Generation and movement are never automatically retried. A missing or malformed response after issuing either write is ambiguous; clients perform an authoritative GET-only refresh and require a fresh preview before another move.

Repository idempotent move replay returns the retained receipt without spending again, even after turn advance or restart, plus a current snapshot. Lookup remains scoped to the active map; commands on a replaced map are not recovered through the new active-map endpoint. Map-v2 upgrades recognize exact pre-grounding schemas, preserving existing rows without inventing legacy map context. Startup also supports narrowly recognized exact campaign-director predecessors, including the pre-director/pre-grounding combination. Complete startup validation occurs before commit and rolls back the upgrade on failure. All other unknown or partially upgraded schemas reject without repairs; see [Operations](operations.md#data-directory-and-current-schema) for the exact supported shapes.

The current trusted-local routes use fixed `local-owner` authority on loopback. Repository authorization still derives campaign role and actor control. This is not a remote authentication boundary.

## Snapshots and export

Tactical maps are live session/encounter state and are intentionally excluded from campaign timeline checkpoints, recaps, and campaign transfer exports in this integration. Replaced map rows, commands, receipts, exploration, and provenance remain in the local database, but no restoration or portable import semantics are implied. Adding map checkpoint or export support requires a separately versioned public package with hidden topology and principal/token bindings excluded or explicitly re-authorized.

## Renderer

`TacticalMapCanvas` draws only the projection it receives. Each frame is built from that projection alone, so no terrain, token, or visibility is cached from an earlier one. A cell that becomes explored loses its terrain art in the same draw, and a token missing from the projection disappears at once. Two things outlive a frame, both only to plan motion: the previous frame, which the next one is compared with, and the last previewed path, so that movement can follow it. Neither is drawn.

One canvas carries one renderer, reported by `data-renderer` as `pending`, then `pixi` or `canvas2d`. On mount, WebGL2 is checked on a throwaway canvas. Where it is available, Pixi 8.24.0 is loaded with a dynamic import and stays out of the main bundle. Otherwise the Canvas 2D renderer draws synchronously and Pixi is never imported.

Fallbacks keep the camera, cursor, and selection:

- No WebGL2, or the Pixi import fails: Canvas 2D on the same canvas.
- Pixi initialisation fails: the canvas is replaced once, then Canvas 2D.
- Context lost and not restored within 3 seconds: the canvas is replaced once, then Canvas 2D. A restore within 3 seconds stays on Pixi and redraws. Losses caused by the component's own teardown are ignored.

A mount that has fallen back does not retry Pixi. Under StrictMode, the Pixi effect checks for cancellation after the import and before initialisation, so each canvas initialises once. Unmounting during initialisation waits for it to settle, then destroys the renderer.

**Camera.** Screen position is pan plus cell × 40 × zoom. Zoom is clamped to 0.05–4. The wheel multiplies zoom by 1.1 or 0.9 around the pointer, buttons step by 0.25, and Fit leaves a 32px total margin. A press that moves less than 4px on both axes selects a cell; otherwise it pans. Pan and zoom apply immediately, without easing.

Pixi has three palettes in `render/theme.ts`: `default`, `night` for a dark page, where every ground lies lower, and `contrast`. They follow `data-theme` and `data-contrast` on the root element.

The rest of this section, from Drawing to the layers, describes Pixi. The Canvas 2D fallback shares the camera and selection but keeps its original look: flat terrain colours with one symbol per terrain, explored cells faded and slashed, a 22% white grid, its own token and overlay colours, and no contrast theme. On a dark page the stylesheet turns its whole canvas down. It draws synchronously on each change, and each draw starts from the context's default state, so a picture never depends on an earlier one.

**Drawing.** Pixi has no ticker. It draws on the next animation frame after a change to the frame, camera, size, cursor, or theme, or while a motion runs, and combines several changes into one draw. Drawing stops while the page is hidden or the canvas has zero size, and one draw follows the return. There is one exception, in both renderers: a new projection that arrives while the map is hidden is drawn once immediately, so an old picture can never reappear. In development builds only, the draw total is written to `data-frame-count`.

**Layers,** bottom to top: terrain, fog, grid, reachable, path, tokens, cursor. Every layer lives in world space, and only the top-level renderer applies the camera.

- **Terrain.** Each terrain, including the `unknown` placeholder, has a procedural texture with four variants, chosen by an FNV-1a hash of the map ID and cell. The shapes stay distinct without colour. Visible walls get a 3px lit top edge and a 6px shadow on sides that face a visible non-wall cell. Absent and explored neighbours are never consulted.
- **Fog.** Absent cells show the plain background. Explored cells show one neutral tone with diagonal hatching. A visible cell's outer quarter darkens by at most 15%, on sides that face a non-visible cell.
- **Glow.** A decorative warm halo, six cells in radius around the controlled token, is clipped to visible cells and dims by at most 12% at its edge. It is an ornament, not a light rule, so it changes no visibility. It is absent when no token is controlled and in the contrast theme.
- **Grid.** 1px white lines at 14% opacity (10% on a dark page, 40% in the contrast theme) surround projected cells. They are hidden when a cell is under 12px.
- **Reachable.** A green fill at 22%, with a 2px outline only on sides that border a non-reachable cell.
- **Path.** A 4px gold line with a dark casing, a dot at each interior point, and a ring at the destination. It needs two or more points, drawn through the centre of the controlled token's footprint.
- **Tokens.** A disc with a coloured ring, a drop shadow, and a monogram, 84% of the footprint's shorter side. The ring shape carries disposition: solid for friendly, dashed for neutral, and solid with four outward notches for hostile. The controlled token has an extra pale ring. Full labels appear from zoom 1.25, cut to 14 characters. Tokens draw by y, then x, then ID, with the controlled token last.
- **Cursor.** A white 3px corner bracket with a dark casing, at the cursor, or at the selection when there is no cursor.

**Movement** follows only the server's previewed path.

- A preview path of two or more points is kept for the next frame only, and only when it starts at the controlled token's position. If the token was at that start and is now at the path's end, it moves along the path at constant speed for `min(900, 110 ms × segments)`.
- Any other position change, or a new token, fades in over 160 ms at its new position. No token glides between two points, because that would show a route the server did not provide.
- The first frame of a map has no motion. A new frame ends any running motion at once. Selection and the text table use the new position immediately.
- With `prefers-reduced-motion: reduce`, every duration is zero.
- A hidden tab ends running motion, so the final state shows on return.
- Canvas 2D ignores motion, so tokens jump to their new cell.

**Sizing.** The canvas is 100% wide. Its height is `clamp(360px, 62dvh, 760px)`, or `clamp(280px, 52dvh, 520px)` at 720px wide and below. The backing store is the CSS size times the device ratio, clamped to 1–2 for Pixi and kept uncapped (minimum 1) for Canvas 2D. A zero-size measurement keeps the last non-zero size, and before any non-zero size is measured the map uses 640×360.

**Adding a terrain.** Add it to the shared terrain union, which `Terrain` derives from `TacticalMapProjection`. The compiler then requires an entry in each of these: `MapPalette.terrain` in `render/theme.ts`, `PATTERNS` in `render/pixi/terrain.ts`, and `TERRAIN_COLORS` and `TERRAIN_MARKS` in `render/canvas2d.ts`. Update the hand-written legend text in `TacticalMapCanvas.tsx` as well. Variants are generated automatically.

**Adding a layer.** A layer implements `PixiLayer` (`root`, `update`, `setTheme`, `destroy`) and is built by a `PixiLayerFactory`. Add its name to `LAYER_ORDER` in `render/pixi/layer.ts` and its factory to `LAYER_FACTORIES` in `render/pixi/index.ts`; the type requires the factory. Draw in world units, with a cell at 40. Never read the pan, cull by the viewport, or set the root's position, scale, alpha, or parent. Rebuild only when `frame` changes by identity, and apply poses cheaply. Canvas 2D does not draw the new layer.

## Accessibility

The Canvas is visual-only and is paired with a semantic table containing every projected cell and visible occupant. Native table buttons support direct selection. A focusable control group supports arrow-key cursor movement, Enter or Space selection, and plus/minus zoom. The canvas stays `aria-hidden`.

Pixi is configured with pointer and wheel event features off and no focusable accessibility targets, so Tab order is unchanged. The text table is memoised, so pan and zoom do not re-render it. The legend describes the renderer in use: texture names for Pixi, symbols for Canvas 2D.

The text equivalent uses exactly the supplied projection and therefore cannot expose information absent from server output.

## Development fixture

`client/map-fixture.html` renders `TacticalMapCanvas` inside the Adventure Table's wrapper classes with canned projections from `client/src/dev/`, for E2E, screenshots, and timing. Run the client dev server and open `/map-fixture.html?scene=preview`. Scenes are `idle`, `path`, `preview` (select cell 5, 5 to preview a move), `combat`, `terrains`, `conceal`, `move`, and `large`. Add `theme=light`, `system`, or `contrast` (the default is dark, which shows the board in its night colours), or `renderer=2d` to force the fallback. The production build takes only `index.html` as input, so the page does not ship.

## Client integration

Campaign play retains `CampaignRouteMap` for topological world travel and separately renders `TacticalMapPanel` for local movement. Selecting a Canvas or table cell declares a destination and requests a preview. Only an exact server preview enables Confirm. The Confirm bar sticks to the bottom of the map pane while the map is in view, and scrolling the pane on brings any part of the map above it. Canvas never calculates visibility, reachability, path cost, speed, occupancy, or legality.
