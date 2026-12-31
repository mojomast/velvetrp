import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { atlasToolLabels, type AtlasTool } from "./PlaySurface";
import { WorkbenchPreferencesDialog } from "./CommandCenter";
import { SceneStrip } from "./SceneStrip";
import type { SceneHero } from "./scene/SceneHeroes";
import { sceneTint } from "./scene/hours";
import { hourOf, lookOf, type SceneView } from "./scene/ScenePicture";
import type { CampaignWorkbenchPreferences } from "./campaignWorkbenchPreferences";
import { ThemeButton } from "../../../theme/ThemeControls";
import "./adventureTable.css";

export type AdventureTableView = "story" | "map";
type Props = {
  headingRef: RefObject<HTMLHeadingElement>;
  campaignName: string;
  /** Null where neither a place nor a time is known, once that is settled: then there is no strip at all. */
  scene: (SceneView & { heroes?: readonly SceneHero[] }) | null;
  /** On a phone, what the companion column would show, as one line under the scene. */
  phoneStrip?: ReactNode;
  role: string;
  /** Whose turn it is, and what the others are doing. */
  status: { lead: string; rest: string };
  /** Stands beside the status, such as a way to stop waiting. */
  statusAction?: ReactNode;
  view: AdventureTableView;
  onView: (view: AdventureTableView) => void;
  tools: readonly AtlasTool[];
  activeTool: AtlasTool | null;
  onTool: (tool: AtlasTool) => void;
  onBack: () => void;
  exitDisabled: boolean;
  /** One slim line while a fight goes on. */
  fight?: ReactNode;
  /** At most one notice; see TableNotice. */
  notice?: ReactNode;
  /**
   * Stands to the left of the story: about 380px beside it, over it where there is less room, and always above the
   * input. While something is mounted here, Character in the header opens and closes it; without it, Character opens
   * its drawer.
   */
  sheet?: { content: (close: () => void) => ReactNode; open: boolean; onOpen: (open: boolean) => void };
  story: ReactNode;
  map: ReactNode;
  composer: ReactNode;
  /** The column to the right of the story. */
  companion: ReactNode;
  tableControls: ReactNode;
  campaignNav: ReactNode;
  preferences: CampaignWorkbenchPreferences;
  onPreferences: (preferences: CampaignWorkbenchPreferences) => void;
};

/** Below this the sheet and a readable story no longer fit side by side. The stylesheet has the same number. */
const SHEET_COVERS = "(max-width: 1199px)";

function useMedia(query: string): boolean {
  const read = () => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const change = () => setMatches(media.matches);
    change();
    media.addEventListener?.("change", change);
    return () => media.removeEventListener?.("change", change);
  }, [query]);
  return matches;
}

/** Labelled line icons: meaning always comes from adjacent text. */
export function TableIcon({ name }: { name: "story" | "map" | "character" | "context" | "dice" | "tools" | "arrow" }) {
  const paths = {
    story: "M12 5C9 3 5 3 2 4v15c3-1 7-1 10 1 3-2 7-2 10-1V4c-3-1-7-1-10 1Zm0 0v15",
    map: "m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2V5Zm6-2v16m6-14v16",
    character: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 8 0 0 1 16 0v2",
    context: "M5 3h14v18H5V3Zm4 5h6m-6 4h6m-6 4h4",
    dice: "m12 2 10 6v8l-10 6L2 16V8l10-6Zm0 0 5 13H7L12 2ZM2 8l5 7 5 7 5-7 5-7M2 16l5-1m10 0 5 1",
    tools: "M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M5 19h.01M12 19h.01M19 19h.01",
    arrow: "M5 12h14m-6-6 6 6-6 6",
  };
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "tools" ? 3 : 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

/** One story/map viewport and one composer, kept mounted across every tool visit. */
export function AdventureTable({
  headingRef,
  campaignName,
  scene,
  phoneStrip,
  role,
  status,
  statusAction,
  view,
  onView,
  tools,
  activeTool,
  onTool,
  onBack,
  exitDisabled,
  fight,
  notice,
  sheet,
  story,
  map,
  composer,
  companion,
  tableControls,
  campaignNav,
  preferences,
  onPreferences,
}: Props) {
  const menuRef = useRef<HTMLDialogElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const displayRef = useRef<HTMLDialogElement>(null);
  const storyRef = useRef<HTMLElement>(null);
  const mapRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const companionRef = useRef<HTMLElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const characterRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const primaryTools = ["character", "context", "dice"] as const;
  const secondaryTools = tools.filter((tool) => !primaryTools.some((primary) => primary === tool));

  const sheetOpen = Boolean(sheet?.open);
  const covered = useMedia(SHEET_COVERS) && sheetOpen;
  function closeSheet() {
    sheet?.onOpen(false);
    characterRef.current?.focus();
  }
  useEffect(() => {
    if (sheetOpen) sheetRef.current?.focus({ preventScroll: true });
  }, [sheetOpen]);

  function fromMenu(tool: AtlasTool) {
    menuRef.current?.close();
    // Restore a visible origin before opening a drawer; its menu item is now hidden.
    menuButtonRef.current?.focus();
    onTool(tool);
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (activeTool || document.querySelector("dialog[open]")) return;
      const editing =
        event.target instanceof Element && Boolean(event.target.closest("input,textarea,select,[role=textbox]"));
      if (event.key === "?" && !editing && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        onTool("help");
      }
      if (event.key === "c" && sheet && !editing && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        if (sheetOpen) closeSheet();
        else sheet.onOpen(true);
      }
      if (event.key !== "F6") return;
      const panes = [
        sheetRef.current,
        view === "story" ? storyRef.current : mapRef.current,
        composerRef.current,
        companionRef.current,
      ].filter((pane): pane is HTMLElement =>
        Boolean(pane && pane.getClientRects().length && !pane.closest("[inert]")),
      );
      if (!panes.length) return;
      event.preventDefault();
      const index = panes.findIndex((pane) => pane === document.activeElement || pane.contains(document.activeElement));
      const next =
        index < 0
          ? event.shiftKey
            ? panes.length - 1
            : 0
          : (index + (event.shiftKey ? panes.length - 1 : 1)) % panes.length;
      panes[next]?.focus();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [activeTool, onTool, view, sheet, sheetOpen]);

  return (
    <main
      className="adventure-table"
      data-adventure-table="true"
      data-view={view}
      data-sheet={sheetOpen}
      data-scene={scene !== null}
      style={
        scene && (scene.place || scene.time)
          ? ({ "--scene-tint": sceneTint(lookOf(scene), hourOf(scene.time)) } as CSSProperties)
          : undefined
      }
    >
      <a
        className="table-skip"
        href="#table-action"
        onClick={(event) => {
          event.preventDefault();
          composerRef.current?.focus();
          composerRef.current?.scrollIntoView({ block: "nearest" });
        }}
      >
        Skip to your action
      </a>
      <header className="table-header">
        <button
          type="button"
          className="table-brand"
          onClick={onBack}
          disabled={exitDisabled}
          aria-label="Back to campaign"
          title="Back to campaign"
        >
          <span className="table-monogram" aria-hidden="true">
            V
          </span>
        </button>
        <h1 ref={headingRef} tabIndex={-1}>
          {campaignName}
        </h1>
        <nav className="table-navigation" aria-label="Play tools">
          <div
            ref={tabsRef}
            className="table-view-tabs"
            role="tablist"
            aria-label="Adventure view"
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next =
                event.key === "Home" ? "story" : event.key === "End" ? "map" : view === "story" ? "map" : "story";
              onView(next);
              tabsRef.current?.querySelector<HTMLButtonElement>(`[data-view="${next}"]`)?.focus();
            }}
          >
            {(["story", "map"] as const).map((mode) => (
              <button
                type="button"
                role="tab"
                data-view={mode}
                id={`table-${mode}-tab`}
                key={mode}
                aria-selected={view === mode}
                aria-controls={`table-${mode}`}
                tabIndex={view === mode ? 0 : -1}
                onClick={() => onView(mode)}
              >
                {mode === "story" ? "Story" : "Map"}
              </button>
            ))}
          </div>
          {primaryTools
            .filter((tool) => tools.includes(tool))
            .map((tool) => {
              const beside = tool === "character" && sheet;
              return (
                <button
                  type="button"
                  key={tool}
                  ref={tool === "character" ? characterRef : undefined}
                  data-atlas-tool={tool}
                  aria-label={atlasToolLabels[tool]}
                  title={atlasToolLabels[tool]}
                  aria-expanded={beside ? sheetOpen : activeTool === tool}
                  aria-controls={beside ? "table-sheet" : `atlas-${tool}`}
                  aria-haspopup={beside ? undefined : "dialog"}
                  onClick={() => (beside ? beside.onOpen(!sheetOpen) : onTool(tool))}
                >
                  <TableIcon name={tool} />
                  <span>{tool === "context" ? "Journal" : atlasToolLabels[tool]}</span>
                </button>
              );
            })}
          <ThemeButton />
          <button
            ref={menuButtonRef}
            type="button"
            className="table-menu-button"
            aria-haspopup="dialog"
            aria-label="Table tools"
            title="Table tools"
            onClick={() => menuRef.current?.showModal()}
          >
            <TableIcon name="tools" />
            <span>Tools</span>
          </button>
        </nav>
      </header>
      {scene && <SceneStrip {...scene} slim={view === "map"} />}
      {phoneStrip && <div className="table-phone-strip">{phoneStrip}</div>}
      <div className="table-notices">{fight}</div>
      <div className="table-layout">
        {sheet && (
          <section
            ref={sheetRef}
            id="table-sheet"
            className="table-sheet"
            aria-label="Character sheet"
            tabIndex={-1}
            hidden={!sheetOpen}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              event.preventDefault();
              closeSheet();
            }}
          >
            {sheet.content(closeSheet)}
          </section>
        )}
        {covered && <div className="table-sheet-shade" aria-hidden="true" onClick={closeSheet} />}
        <section className="table-stage" aria-label="Adventure room">
          <div className="table-notice-slot">{notice}</div>
          <section
            ref={storyRef}
            id="table-story"
            className="table-story"
            role="tabpanel"
            aria-labelledby="table-story-tab"
            tabIndex={0}
            hidden={view !== "story"}
            {...(covered ? { inert: "" } : {})}
          >
            {story}
          </section>
          <section
            ref={mapRef}
            id="table-map"
            className="table-map"
            role="tabpanel"
            aria-labelledby="table-map-tab"
            tabIndex={0}
            hidden={view !== "map"}
            {...(covered ? { inert: "" } : {})}
          >
            {map}
          </section>
          <div ref={composerRef} className="table-action" id="table-action" tabIndex={-1}>
            <div className="table-action-status">
              <p role="status">
                <strong>{status.lead}</strong> {status.rest}
              </p>
              {statusAction}
            </div>
            {composer}
          </div>
        </section>
        <aside ref={companionRef} className="table-companion" tabIndex={-1} aria-label="Your adventure companion">
          {companion}
        </aside>
      </div>
      <dialog ref={menuRef} className="table-dialog" aria-labelledby="table-tools-heading">
        <header>
          <h2 id="table-tools-heading">Table tools</h2>
          <button type="button" onClick={() => menuRef.current?.close()} aria-label="Close table tools">
            Close
          </button>
        </header>
        <p className="table-dialog-intro">
          {role === "Spectator" ? "You are watching this game." : `You are here as ${role.toLowerCase()}.`} The story
          and your words stay as they are.
        </p>
        <nav className="table-tool-grid" aria-label="More play tools">
          {secondaryTools.map((tool) => (
            <button type="button" key={tool} data-atlas-tool={tool} onClick={() => fromMenu(tool)}>
              {atlasToolLabels[tool]}
            </button>
          ))}
        </nav>
        <div className="table-session-controls">{tableControls}</div>
        <div className="table-menu-footer">
          <button
            type="button"
            onClick={() => {
              menuRef.current?.close();
              menuButtonRef.current?.focus();
              displayRef.current?.showModal();
            }}
          >
            Display
          </button>
          {campaignNav}
        </div>
        <p className="table-keyboard-hint">
          <kbd>Ctrl</kbd> <kbd>Enter</kbd> sends your words. <kbd>F6</kbd> moves between the parts of the screen.{" "}
          <kbd>C</kbd> opens your character. <kbd>?</kbd> opens the player’s guide.
        </p>
      </dialog>
      <WorkbenchPreferencesDialog
        dialogRef={displayRef}
        preferences={preferences}
        onChange={onPreferences}
        simplified
      />
    </main>
  );
}

const FIRST_MOVES: readonly { label: string; text: string }[] = [
  { label: "Look around", text: "I take a moment to look around. What stands out?" },
  { label: "Introduce myself", text: "I introduce myself to the people here and ask what is happening." },
  { label: "Find a lead", text: "I look for a clue about where to go next." },
];

/** Suggestions are editable intentions, never submitted commands. */
export function FirstTurnGuide({
  disabled,
  ideas = [],
  onSuggestion,
  onHelp,
}: {
  disabled: boolean;
  /** First moves that fit this moment. Without any, moves that fit every beginning. */
  ideas?: readonly { label: string; text: string }[];
  onSuggestion: (text: string) => void;
  onHelp: () => void;
}) {
  return (
    <section className="table-first-turn" aria-labelledby="first-turn-heading">
      <h3 id="first-turn-heading">What will you do?</h3>
      <p>Write what your hero tries, in your own words. Or start from one of these and change it.</p>
      <div className="table-starters" role="group" aria-label="First action ideas">
        {(ideas.length ? ideas : FIRST_MOVES).map(({ label, text }) => (
          <button type="button" disabled={disabled} key={label} onClick={() => onSuggestion(text)}>
            {label}
          </button>
        ))}
        <button type="button" className="table-starter-help" onClick={onHelp}>
          How to play
        </button>
      </div>
    </section>
  );
}
