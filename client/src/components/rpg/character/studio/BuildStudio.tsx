import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AbilityStep } from "./AbilityStep";
import { BackgroundStep } from "./BackgroundStep";
import { ChoiceStep } from "./ChoiceStep";
import { ReviewStep } from "./ReviewStep";
import { SpellStep } from "./SpellStep";
import { StartStep } from "./StartStep";
import { StepProgress, StepRail } from "./StepRail";
import { WhoStep, type WhoStepProps } from "./WhoStep";
import { candidatesFor, groupOf, railSteps, resumeStep, stepOrder } from "./studioSteps";
import {
  CURRENT_PREVIEW_KEY,
  type StudioCandidate,
  type StudioChange,
  type StudioController,
  type StudioDraft,
  type StudioDraftSummary,
  type StudioPreset,
  type StudioPreviewEntry,
  type StudioPreviewMap,
  type StudioStepId,
} from "./studioTypes";
import { BACKGROUND_WORDS, changeWords, SAVE_WORDS, SHELL_WORDS, STEP_WORDS, WHO_WORDS } from "./studioWords";
import "./studio.css";

export interface StudioSheetSlotProps {
  draft: StudioDraft;
  /** The option under the pointer or keyboard, when there is one; else the draft as it is. */
  entry: StudioPreviewEntry | undefined;
  /** The draft as it is. */
  current: StudioPreviewEntry | undefined;
  /** True while `entry` is an option being looked at, so changes can be marked. */
  highlight: boolean;
  placement: "side" | "sheet" | "review";
}
export interface StudioGuideSlotProps {
  draft: StudioDraft;
  onApply: (change: StudioChange, label: string) => void;
  placement: "side" | "sheet";
}

export interface BuildStudioProps {
  personas: ReadonlyArray<{ id: string; name: string }>;
  /** Unfinished heroes that can be picked up again. */
  resumable?: ReadonlyArray<StudioDraftSummary>;
  /** The open draft (useStudioDraft), or null before one is started or picked up. */
  studio: StudioController | null;
  /** usePreview's entries: one per candidate key, and the draft as it is under CURRENT_PREVIEW_KEY. */
  preview: StudioPreviewMap;
  /** The options of the step on screen, to preview all at once. */
  onCandidatesChange: (candidates: StudioCandidate[]) => void;
  /** Ready-made heroes: undefined while loading, null or empty when there are none. */
  presets?: ReadonlyArray<StudioPreset> | null;
  /** Starts a new hero for this character (quietly, with the fixed set of scores). Rejects on failure. */
  onStart: (personaId: string) => Promise<unknown>;
  onResume: (draftId: string) => unknown;
  onReroll?: () => Promise<unknown>;
  /** Whether rolling dice can be chosen for this hero. */
  canRoll?: boolean;
  onFinish: () => Promise<unknown>;
  onDone?: () => void;
  renderSheet: (props: StudioSheetSlotProps) => ReactNode;
  renderGuide?: (props: StudioGuideSlotProps) => ReactNode;
  renderPersonaCreator?: WhoStepProps["renderPersonaCreator"];
  now?: () => number;
  /** Arrow keys choose a card after this pause (ms). */
  commitDelay?: number;
}

export const STUDIO_WIDE_QUERY = "(min-width: 1024px)";
function useWide(): boolean {
  const query = () => (typeof window.matchMedia === "function" ? window.matchMedia(STUDIO_WIDE_QUERY) : null);
  const [wide, setWide] = useState(() => query()?.matches ?? true);
  useEffect(() => {
    const list = query();
    if (!list) return;
    const changed = () => setWide(list.matches);
    list.addEventListener?.("change", changed);
    return () => list.removeEventListener?.("change", changed);
  }, []);
  return wide;
}
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** The character studio: a calm, step-by-step way to make a hero, with the sheet and the guide beside it. */
export function BuildStudio({
  personas,
  resumable = [],
  studio,
  preview,
  onCandidatesChange,
  presets,
  onStart,
  onResume,
  onReroll,
  canRoll = false,
  onFinish,
  onDone,
  renderSheet,
  renderGuide,
  renderPersonaCreator,
  now = Date.now,
  commitDelay = 400,
}: BuildStudioProps) {
  const draft = studio?.draft ?? null;
  const wide = useWide();
  const [step, setStep] = useState<StudioStepId>(() => (draft ? resumeStep(draft) : "who"));
  const [visited, setVisited] = useState<ReadonlySet<StudioStepId>>(() => new Set([step]));
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [open, setOpen] = useState<"sheet" | "ask" | null>(null);
  const [sideTab, setSideTab] = useState<"sheet" | "guide">("sheet");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [finished, setFinished] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const startedNew = useRef(false);
  const draftId = draft?.id ?? null;
  const lastDraftId = useRef(draftId);

  const go = useCallback((next: StudioStepId) => {
    moved.current = true;
    setStep(next);
    setFocusKey(null);
    setVisited((seen) => (seen.has(next) ? seen : new Set([...seen, next])));
  }, []);

  // A new draft opens on Start; one picked up again opens where something is left.
  useEffect(() => {
    if (draftId === lastDraftId.current) return;
    lastDraftId.current = draftId;
    setFinished(false);
    if (!draft) {
      go("who");
      return;
    }
    go(startedNew.current ? "start" : resumeStep(draft));
    startedNew.current = false;
  }, [draftId, draft, go]);

  // Spells come and go with the calling; never stay on a step that is gone.
  const order = stepOrder(draft);
  const orderKey = order.join(",");
  useEffect(() => {
    if (!orderKey.split(",").includes(step)) go("review");
  }, [orderKey, step, go]);

  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [step]);

  const candidates = useMemo(() => candidatesFor(step, draft), [step, draft]);
  const candidateSignature = `${step}|${draftId}|${draft?.revision}|${candidates.map((c) => c.key).join(",")}`;
  const latestCandidates = useRef(candidates);
  latestCandidates.current = candidates;
  useEffect(() => {
    onCandidatesChange(latestCandidates.current);
  }, [candidateSignature, onCandidatesChange]);

  const apply = useCallback(
    (change: StudioChange, label: string) => {
      void studio?.apply(change, label);
    },
    [studio],
  );

  useEffect(() => {
    if (!studio) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || typing(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey && studio.canUndo) {
        event.preventDefault();
        studio.undo();
      } else if (((key === "z" && event.shiftKey) || key === "y") && studio.canRedo) {
        event.preventDefault();
        studio.redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [studio]);

  const current = preview.get(CURRENT_PREVIEW_KEY);
  const looked = focusKey ? preview.get(focusKey) : undefined;
  const names = useMemo(() => {
    const map = new Map<string, string>();
    if (!draft) return map;
    const groupNames = (group: "race" | "class" | "background", prefix: string) =>
      (groupOf(draft, group)?.options ?? []).forEach((option, index) => map.set(`${prefix}-${index}`, option.name));
    groupNames("race", "race");
    groupNames("class", "class");
    groupNames("background", "past");
    map.set("gear-kit", BACKGROUND_WORDS.kit.title);
    map.set("gear-currency", BACKGROUND_WORDS.currency.title);
    return map;
  }, [draft]);
  const announcement = focusKey ? changeWords(names.get(focusKey) ?? "", looked, current) : "";

  const heroName = personas.find((persona) => persona.id === draft?.personaId)?.name ?? "Your hero";
  const rail = railSteps(draft, step, visited, finished);
  const index = order.indexOf(step);
  const previous = index > 0 ? order[index - 1] : undefined;
  const next = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const canNext = Boolean(next && draft && step !== "who") || (step === "who" && Boolean(draft));
  const goNext = () => {
    if (next && canNext) go(next);
  };

  const start = async (personaId: string) => {
    if (starting) return;
    setStarting(true);
    setStartError("");
    startedNew.current = true;
    try {
      await onStart(personaId);
    } catch {
      startedNew.current = false;
      setStartError(WHO_WORDS.startFailed);
    } finally {
      setStarting(false);
    }
  };

  const sheet = (placement: StudioSheetSlotProps["placement"]) =>
    draft
      ? renderSheet({
          draft,
          entry: placement === "review" ? current : (looked ?? current),
          current,
          highlight: placement !== "review" && Boolean(looked),
          placement,
        })
      : null;
  const guide = (placement: StudioGuideSlotProps["placement"]) =>
    draft && renderGuide ? renderGuide({ draft, onApply: apply, placement }) : null;

  const words = STEP_WORDS[step];
  const busy = starting || finished;
  const body = (() => {
    if (step === "who" || !draft)
      return (
        <WhoStep
          personas={personas}
          resumable={resumable}
          now={now()}
          busy={starting}
          error={startError}
          onPick={(personaId) => void start(personaId)}
          onResume={(id) => {
            startedNew.current = false;
            onResume(id);
          }}
          renderPersonaCreator={renderPersonaCreator}
        />
      );
    switch (step) {
      case "start":
        return (
          <StartStep
            presets={presets}
            busy={busy}
            onSelf={() => go("ancestry")}
            onPreset={(preset) => {
              apply(preset.change, `Quick build: ${preset.name}`);
              go("review");
            }}
            onGuide={() => {
              if (wide) setSideTab("guide");
              else setOpen("ask");
              go("ancestry");
            }}
          />
        );
      case "ancestry":
      case "calling":
        return (
          <ChoiceStep
            key={step}
            group={step === "ancestry" ? "race" : "class"}
            labelledBy="studio-step-heading"
            draft={draft}
            preview={preview}
            commitDelay={commitDelay}
            disabled={busy}
            onPreview={setFocusKey}
            onConfirm={goNext}
            onChoose={({ reference, key, name }) => {
              const group = step === "ancestry" ? "race" : "class";
              const fixed = preview.get(key)?.normalizedChange;
              apply(fixed ?? { selections: { [group]: reference } }, `${STEP_WORDS[step].label}: ${name}`);
            }}
          />
        );
      case "abilities":
        return (
          <AbilityStep
            draft={draft}
            current={current}
            onApply={apply}
            onReroll={onReroll}
            canRoll={canRoll && Boolean(onReroll)}
            disabled={busy}
          />
        );
      case "background":
        return (
          <BackgroundStep
            labelledBy="studio-step-heading"
            draft={draft}
            preview={preview}
            onApply={apply}
            onPreview={setFocusKey}
            onConfirm={goNext}
            commitDelay={commitDelay}
            disabled={busy}
          />
        );
      case "spells":
        return <SpellStep draft={draft} onApply={apply} onNext={goNext} disabled={busy} />;
      case "review":
        return (
          <ReviewStep
            draft={draft}
            heroName={heroName}
            sheet={wide ? null : sheet("review")}
            onGo={go}
            onFinish={onFinish}
            onFinished={() => setFinished(true)}
            finished={finished}
            onDone={onDone}
          />
        );
      default:
        return null;
    }
  })();

  const saveWords = studio ? (SAVE_WORDS[studio.saveState] ?? "") : "";
  const main = (
    <section className="studio-main" aria-labelledby="studio-step-heading">
      {!wide ? <StepProgress steps={rail} /> : null}
      <h2 id="studio-step-heading" ref={heading} tabIndex={-1} className="studio-heading">
        {words.heading}
      </h2>
      <p className="studio-intro">{words.intro}</p>
      {body}
      {wide && !finished ? (
        <div className="studio-nav">
          {previous ? (
            <button type="button" className="studio-secondary" onClick={() => go(previous)}>
              {SHELL_WORDS.back}
            </button>
          ) : (
            <span />
          )}
          {next ? (
            <button type="button" className="studio-primary" disabled={!canNext} onClick={goNext}>
              {SHELL_WORDS.next}: {STEP_WORDS[next].label}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );

  const covered = !wide && open !== null;
  return (
    <div className="studio" data-layout={wide ? "wide" : "phone"}>
      <div className="studio-frame" {...(covered ? { inert: "" } : {})}>
        <header className="studio-top">
          <h1 className="studio-title">
            {SHELL_WORDS.title}
            {draft ? <span className="studio-title__who"> · {heroName}</span> : null}
          </h1>
          {studio ? (
            <div className="studio-tools">
              <span className="studio-save" role="status" data-state={studio.saveState}>
                {saveWords}
              </span>
              <button
                type="button"
                className="studio-tool"
                disabled={!studio.canUndo}
                aria-keyshortcuts="Control+Z Meta+Z"
                onClick={studio.undo}
              >
                {SHELL_WORDS.undo}
              </button>
              <button
                type="button"
                className="studio-tool"
                disabled={!studio.canRedo}
                aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
                onClick={studio.redo}
              >
                {SHELL_WORDS.redo}
              </button>
            </div>
          ) : null}
        </header>
        <div className="studio-body">
          {wide ? <StepRail steps={rail} onGo={go} /> : null}
          {main}
          {wide && draft ? (
            <SidePanel tab={renderGuide ? sideTab : "sheet"} onTab={setSideTab} hasGuide={Boolean(renderGuide)}>
              {sideTab === "guide" && renderGuide ? guide("side") : sheet("side")}
            </SidePanel>
          ) : null}
        </div>
        {!wide && !finished ? (
          <nav className="studio-bottom" aria-label={SHELL_WORDS.steps}>
            <button
              type="button"
              className="studio-secondary"
              disabled={!previous}
              onClick={() => previous && go(previous)}
            >
              {SHELL_WORDS.back}
            </button>
            {draft ? (
              <button
                type="button"
                className="studio-secondary"
                aria-haspopup="dialog"
                onClick={() => setOpen("sheet")}
              >
                {SHELL_WORDS.sheet}
              </button>
            ) : null}
            {draft && renderGuide ? (
              <button type="button" className="studio-secondary" aria-haspopup="dialog" onClick={() => setOpen("ask")}>
                {SHELL_WORDS.ask}
              </button>
            ) : null}
            {next ? (
              <button type="button" className="studio-primary" disabled={!canNext} onClick={goNext}>
                {SHELL_WORDS.next}
              </button>
            ) : null}
          </nav>
        ) : null}
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>
      </div>
      {covered ? (
        <BottomSheet title={open === "ask" ? SHELL_WORDS.guide : SHELL_WORDS.sheet} onClose={() => setOpen(null)}>
          {open === "ask" ? guide("sheet") : sheet("sheet")}
        </BottomSheet>
      ) : null}
    </div>
  );
}

function SidePanel({
  tab,
  onTab,
  hasGuide,
  children,
}: {
  tab: "sheet" | "guide";
  onTab: (tab: "sheet" | "guide") => void;
  hasGuide: boolean;
  children: ReactNode;
}) {
  const tabs = hasGuide ? (["sheet", "guide"] as const) : (["sheet"] as const);
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tabs[(tabs.indexOf(tab as never) + 1) % tabs.length]!;
    onTab(next);
    refs.current.get(next)?.focus();
  };
  return (
    <aside className="studio-side" aria-label={tab === "guide" ? SHELL_WORDS.guide : SHELL_WORDS.sheet}>
      {hasGuide ? (
        <div className="studio-tabs" role="tablist" onKeyDown={onKeyDown}>
          {tabs.map((id) => (
            <button
              key={id}
              ref={(node) => {
                if (node) refs.current.set(id, node);
              }}
              type="button"
              role="tab"
              id={`studio-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="studio-side-panel"
              tabIndex={tab === id ? 0 : -1}
              onClick={() => onTab(id)}
            >
              {id === "guide" ? SHELL_WORDS.guide : SHELL_WORDS.sheet}
            </button>
          ))}
        </div>
      ) : null}
      <div
        id="studio-side-panel"
        className="studio-side__panel"
        {...(hasGuide ? { role: "tabpanel", "aria-labelledby": `studio-tab-${tab}` } : {})}
      >
        {children}
      </div>
    </aside>
  );
}

/** A sheet that rises from the bottom of a phone: Escape or Close puts it away and focus goes back. */
function BottomSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const close = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    close.current?.focus();
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);
  return (
    <div className="studio-sheet-layer">
      <div className="studio-sheet-backdrop" aria-hidden="true" onClick={onClose} />
      <div
        className="studio-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-sheet-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="studio-sheet__head">
          <span className="studio-sheet__grip" aria-hidden="true" />
          <h2 id="studio-sheet-title">{title}</h2>
          <button type="button" ref={close} className="studio-tool" onClick={onClose}>
            {SHELL_WORDS.close}
          </button>
        </div>
        <div className="studio-sheet__body">{children}</div>
      </div>
    </div>
  );
}
