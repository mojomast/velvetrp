/*
 * Development-only page for E2E, screenshots and timing of the tactical map. Vite's production build takes only
 * index.html as input, so neither this module nor map-fixture.html ships.
 *
 * Query: scene=idle|path|combat|terrains|move|large, theme=contrast, renderer=2d (handled by the HTML).
 */
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "../styles.css";
import "../components/rpg/play/adventureTable.css";
import { TacticalMapCanvas } from "../components/rpg/map/TacticalMapCanvas";
import { buildScene, type Scene } from "./mapFixtureScenes";

/** The markup around the canvas copies TacticalMapPanel's, so that the app's own styles lay it out. */
function Fixture({ scene }: { scene: Scene }) {
  const [projection, setProjection] = useState(scene.projection);
  const path = projection.authoritativePath;
  return (
    <main className="table-map">
      <aside className="campaign-context-drawer">
        <section className="tactical-map-panel" aria-labelledby="tactical-map-heading">
          <header>
            <h2 id="tactical-map-heading">Lamplit Vault</h2>
            <span>{scene.mode}</span>
          </header>
          <TacticalMapCanvas projection={projection} controlledTokenId={scene.controlledTokenId} />
          {path && (
            <div className="tactical-map-confirm" role="group" aria-label="Confirm tactical movement">
              <p>The highlighted server path costs {(path.length - 1) * 5} feet.</p>
              <button type="button" className="primary" onClick={() => scene.moved && setProjection(scene.moved)}>
                Confirm move
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => setProjection({ ...projection, authoritativePath: null })}
              >
                Cancel preview
              </button>
            </div>
          )}
          <p role="status" aria-label="Map selection">
            Select a token to inspect it, or an empty visible cell to preview movement.
          </p>
          <details className="tactical-movement-details">
            <summary>Movement allowance and map revisions</summary>
            <p>Fixture data; no server is involved.</p>
          </details>
          <p className="tactical-map-notice" role="status">
            Server-owned movement and visibility.
          </p>
          {/* Like the panel's 15 second refresh: equal content in a new object. */}
          <button type="button" className="ghost" onClick={() => setProjection(structuredClone(projection))}>
            Refresh tactical map
          </button>
          {scene.name === "large" && (
            <button
              type="button"
              className="ghost"
              onClick={() =>
                // One changed tile makes a whole new frame of the same map, which every layer rebuilds from.
                setProjection({
                  ...projection,
                  tiles: projection.tiles.map((tile, index) =>
                    index === 65 ? { ...tile, terrain: tile.terrain === "floor" ? "stone" : "floor" } : tile,
                  ),
                })
              }
            >
              Change one tile
            </button>
          )}
        </section>
      </aside>
    </main>
  );
}

const query = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = query.get("theme") === "contrast" ? "contrast" : "dark";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Fixture scene={buildScene(query.get("scene"))} />
  </React.StrictMode>,
);
