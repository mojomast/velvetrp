/*
 * Development-only page for E2E, screenshots and timing of the tactical map. Vite's production build takes only
 * index.html as input, so neither this module nor map-fixture.html ships.
 *
 * Query: scene=idle|path|preview|combat|terrains|conceal|move|large, theme=light|dark|system|contrast,
 * renderer=2d (handled by the HTML), turn=own for the combat bar and action list of a player's own turn.
 */
import React, { useState, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import "../styles.css";
import "../components/rpg/play/adventureTable.css";
import "../components/rpg/play/combatCommandBar.css";
import "../components/rpg/play/situationActions.css";
import { TacticalMapCanvas } from "../components/rpg/map/TacticalMapCanvas";
import { AdventureActionComposer } from "../components/rpg/play/AdventureActionComposer";
import { buildScene, type Scene } from "./mapFixtureScenes";

const ignore = () => undefined;

/** CombatCommandBar's markup on the player's own turn. */
const combatBar = (
  <section className="combat-command-bar" aria-label="Combat controls">
    <div className="combat-command-status">
      <p className="eyebrow">ROUND 2 · YOUR TURN</p>
      <p className="combat-command-hint">Choose an action from the options below, or end your turn.</p>
      <p className="combat-command-hint">0:00 remaining</p>
    </div>
    <div className="combat-command-actions">
      <button type="button" className="primary" tabIndex={-1}>
        End turn
      </button>
      <button type="button" className="ghost" tabIndex={-1}>
        Open combat
      </button>
    </div>
  </section>
);

const OPTIONS = ["Attack: Goblin 2", "Grapple: Goblin 2", "Shove: Goblin 2", "Dash", "Disengage", "Ready", "Hide"];

/** SituationActions' markup with its options shown, which is how it starts. */
const situationActions = (
  <section className="situation-actions" aria-label="Situation actions">
    <div className="situation-actions-heading">
      <p className="eyebrow">ROUND 2 · YOUR TURN</p>
      <div className="situation-heading-end">
        <h3>What can I do?</h3>
        <span className="situation-count" aria-hidden="true">
          9
        </span>
        <button type="button" className="ghost situation-toggle">
          Hide options
        </button>
      </div>
    </div>
    <div className="situation-action-buttons">
      {[...OPTIONS, "Flee", "End turn"].map((label) => (
        <button type="button" className="ghost" key={label}>
          {label}
        </button>
      ))}
    </div>
    <p className="situation-note">
      Each button writes an exact declaration. Add context from your character sheet, then declare it; the DM accepts or
      rejects the attempt and resolves it against the rules.
    </p>
  </section>
);

/**
 * The Adventure Table around its map pane, with the same classes and so the same pane heights as the real page: a
 * bare wrapper hid layout and button-style faults. Its own controls are out of the Tab order, which starts at the map.
 */
function Table({ ownTurn, children }: { ownTurn: boolean; children: ReactNode }) {
  return (
    <main>
      <div className="adventure-table">
        <header className="table-header">
          <button type="button" className="table-brand" tabIndex={-1}>
            <span className="table-monogram" aria-hidden="true">
              V
            </span>
            <span>
              VELVET<small>Back to campaign</small>
            </span>
          </button>
          <div className="table-campaign">
            <span className="table-eyebrow">ADVENTURE TABLE</span>
            <h1>Fixture campaign</h1>
          </div>
          <span className="table-role">Game master</span>
          <button type="button" className="table-menu-button" tabIndex={-1}>
            Table tools
          </button>
        </header>
        <div className="table-layout">
          <section className="table-stage" aria-label="Adventure room">
            <nav className="table-navigation" aria-label="Play tools">
              <div className="table-view-tabs">
                <button type="button" tabIndex={-1}>
                  Story
                </button>
                <button type="button" aria-selected="true" tabIndex={-1}>
                  Map
                </button>
              </div>
            </nav>
            <div className="table-notices">
              <button type="button" tabIndex={-1}>
                Enable ready checks
              </button>
              {ownTurn && combatBar}
            </div>
            <section id="table-map" className="table-map">
              <section className="campaign-context-drawer campaign-context-pane" aria-label="Living map">
                <section className="campaign-map-workspace" aria-label="Campaign maps">
                  {["Maps and movement", "World routes and travel"].map((title) => (
                    <details key={title}>
                      <summary tabIndex={-1}>{title}</summary>
                    </details>
                  ))}
                  <div className="button-row" role="group" aria-label="Local map mode">
                    <button type="button" tabIndex={-1}>
                      Exploration grid
                    </button>
                    <button type="button" tabIndex={-1}>
                      Combat grid
                    </button>
                  </div>
                  {children}
                </section>
              </section>
            </section>
            <div className="table-action">
              <div className="table-action-status">Your move</div>
              {ownTurn && situationActions}
              <AdventureActionComposer
                presentation="table"
                actors={[{ actorId: "hero", name: "Visible Hero" }]}
                selectedActorId="hero"
                role="gm"
                eligible
                inactive={false}
                phase="ready"
                declaration=""
                onDeclarationChange={ignore}
                onActorChange={ignore}
                onSubmit={ignore}
                onOpenSheet={ignore}
              />
            </div>
          </section>
          <aside className="table-companion" aria-label="Your adventure companion" />
        </div>
      </div>
    </main>
  );
}

/** The markup around the canvas copies TacticalMapPanel's, so that the app's own styles lay it out. */
function Fixture({ scene, ownTurn }: { scene: Scene; ownTurn: boolean }) {
  const [projection, setProjection] = useState(scene.projection);
  const path = projection.authoritativePath;
  const destination = scene.preview?.at(-1);
  return (
    <Table ownTurn={ownTurn}>
      <section className="tactical-map-panel" aria-labelledby="tactical-map-heading">
        <header>
          <h2 id="tactical-map-heading">Lamplit Vault</h2>
          <span>{scene.mode}</span>
        </header>
        <TacticalMapCanvas
          projection={projection}
          controlledTokenId={scene.controlledTokenId}
          onSelectionChange={(point) => {
            if (destination && point.x === destination.x && point.y === destination.y)
              setProjection({ ...scene.projection, authoritativePath: scene.preview! });
          }}
        />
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
        {scene.concealed && (
          <button type="button" className="ghost" onClick={() => setProjection(scene.concealed!)}>
            Withhold map data
          </button>
        )}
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
    </Table>
  );
}

const query = new URLSearchParams(window.location.search);
const theme = query.get("theme") ?? "";
document.documentElement.dataset.theme = ["light", "system", "contrast"].includes(theme) ? theme : "dark";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Fixture scene={buildScene(query.get("scene"))} ownTurn={query.get("turn") === "own"} />
  </React.StrictMode>,
);
