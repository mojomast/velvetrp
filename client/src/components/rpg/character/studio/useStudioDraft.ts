import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../../../../api";
import { createClientId } from "../../../../utils/clientId";
import type { StudioApi } from "./studioApi";
import type { StudioChange, StudioController, StudioDraft, StudioSaveState } from "./studioTypes";

export interface UseStudioDraftOptions {
  /** Ability edits that follow each other within this many ms are saved as one change. */
  mergeDelay?: number;
  /** A fresh idempotency key for each save. */
  newKey?: () => string;
}

export type StudioDraftStatus = "none" | "loading" | "ready" | "missing" | "failed";

/** What useStudioDraft returns: the controller the studio screens use, and what the container needs around it. */
export interface StudioDraftHandle {
  /** The draft with every change not yet confirmed laid over the last saved one. */
  draft: StudioDraft | null;
  status: StudioDraftStatus;
  saveState: StudioSaveState;
  /** For BuildStudio; null until a draft is open. */
  controller: StudioController | null;
  /** Lays the change over the draft at once and saves it; resolves true once saved, false if it was not. */
  apply: (change: StudioChange, label: string) => Promise<boolean>;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Reads the draft again from the server. */
  refresh: () => Promise<void>;
  /** Takes a draft the server just returned (a new draft, say), without reading it again. */
  adopt: (draft: StudioDraft) => void;
  /** Sends any waiting ability edit and resolves once every save has settled, with the saved draft. */
  flush: () => Promise<StudioDraft | null>;
  /** Runs another server write (a reroll) in line with the saves, at the latest revision. Not undoable. */
  mutate: (run: (draft: StudioDraft) => Promise<{ draft: StudioDraft }>) => Promise<StudioDraft>;
}

interface Entry {
  id: number;
  before: StudioChange;
  after: StudioChange;
  label: string;
}
type Settle = (ok: boolean) => void;
type Job =
  | { kind: "change"; change: StudioChange; entryId: number | null; settle: Settle[] }
  | {
      kind: "run";
      run: (draft: StudioDraft) => Promise<{ draft: StudioDraft }>;
      resolve: (draft: StudioDraft) => void;
      reject: (error: unknown) => void;
    };
type ChangeJob = Extract<Job, { kind: "change" }>;

const defaultKey = () => `studio-update-${createClientId()}`;

/** JSON with sorted keys, so two references with their fields in another order compare equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** The draft with a change laid over it: selections and scores only; the server works out the rest. */
export function overlayChange(draft: StudioDraft, change: StudioChange): StudioDraft {
  return {
    ...draft,
    selections: change.selections ? { ...draft.selections, ...change.selections } : draft.selections,
    allocation: change.allocation
      ? ({ method: change.allocation.method, scores: change.allocation.scores } as StudioDraft["allocation"])
      : draft.allocation,
  } as StudioDraft;
}

/** Whether the change would leave the draft exactly as it is. */
export function changesNothing(draft: StudioDraft, change: StudioChange): boolean {
  const selections = Object.entries(change.selections ?? {}).every(
    ([key, value]) => stable(draft.selections[key as keyof StudioDraft["selections"]]) === stable(value),
  );
  const allocation =
    !change.allocation ||
    (draft.allocation.method === change.allocation.method &&
      stable(draft.allocation.scores) === stable(change.allocation.scores));
  return selections && allocation;
}

/**
 * The change that puts back what `change` replaces, or null when it cannot be undone: a field's first pick (there is
 * nothing to go back to) or rolled scores (a roll is never a change).
 */
export function changeBefore(draft: StudioDraft, change: StudioChange): StudioChange | null {
  const before: StudioChange = {};
  if (change.selections) {
    const selections: Record<string, unknown> = {};
    for (const key of Object.keys(change.selections)) {
      const previous = draft.selections[key as keyof StudioDraft["selections"]];
      if (previous === null || previous === undefined || (Array.isArray(previous) && previous.length === 0))
        return null;
      selections[key] = previous;
    }
    before.selections = selections as StudioChange["selections"];
  }
  if (change.allocation) {
    if (draft.allocation.method === "server-roll") return null;
    before.allocation = {
      method: draft.allocation.method,
      scores: draft.allocation.scores,
    } as StudioChange["allocation"];
  }
  return before;
}

/**
 * The open draft, saved as the player goes: every change is one PATCH on the latest revision, ability edits within
 * `mergeDelay` become one, and undo or redo sends the earlier or later values as a new change. A change somebody else
 * made first (409) reloads the draft and says so.
 */
export function useStudioDraft(
  api: Pick<StudioApi, "get" | "update">,
  campaignId: string,
  draftId: string | null,
  options: UseStudioDraftOptions = {},
): StudioDraftHandle {
  const mergeDelay = options.mergeDelay ?? 500;
  const newKey = options.newKey ?? defaultKey;
  const apiRef = useRef(api);
  apiRef.current = api;
  const keyRef = useRef(newKey);
  keyRef.current = newKey;

  const server = useRef<StudioDraft | null>(null);
  const queue = useRef<Job[]>([]);
  const inflight = useRef<Job | null>(null);
  const pending = useRef<ChangeJob | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const running = useRef<Promise<void> | null>(null);
  const undoStack = useRef<Entry[]>([]);
  const redoStack = useRef<Entry[]>([]);
  const nextEntry = useRef(1);
  const generation = useRef(0);
  const live = useRef(true);

  const [view, setView] = useState<{ draft: StudioDraft | null; canUndo: boolean; canRedo: boolean }>({
    draft: null,
    canUndo: false,
    canRedo: false,
  });
  const [status, setStatus] = useState<StudioDraftStatus>(draftId ? "loading" : "none");
  const [saveState, setSaveState] = useState<StudioSaveState>("idle");

  /** The draft as the player sees it: the saved one with every unconfirmed change on top. */
  const local = useCallback((): StudioDraft | null => {
    let draft = server.current;
    if (!draft) return null;
    for (const job of [inflight.current, ...queue.current, pending.current])
      if (job?.kind === "change") draft = overlayChange(draft, job.change);
    return draft;
  }, []);
  const sync = useCallback(() => {
    if (!live.current) return;
    setView({ draft: local(), canUndo: undoStack.current.length > 0, canRedo: redoStack.current.length > 0 });
  }, [local]);
  const busy = () => Boolean(inflight.current || queue.current.length || pending.current);

  const reset = useCallback((draft: StudioDraft | null) => {
    generation.current += 1;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    for (const job of [inflight.current, ...queue.current, pending.current]) settleJob(job, false);
    server.current = draft;
    queue.current = [];
    inflight.current = null;
    pending.current = null;
    running.current = null;
    undoStack.current = [];
    redoStack.current = [];
  }, []);

  const reload = useCallback(async (): Promise<boolean> => {
    const current = server.current;
    if (!current) return false;
    const mine = generation.current;
    try {
      const fresh = await apiRef.current.get(campaignId, current.id);
      if (mine !== generation.current || fresh.id !== current.id) return false;
      server.current = fresh;
      sync();
      return true;
    } catch {
      return false;
    }
  }, [campaignId, sync]);

  const fail = useCallback(
    (job: Job, error: unknown) => {
      const dropped = [job, ...queue.current, pending.current];
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      queue.current = [];
      pending.current = null;
      inflight.current = null;
      const lost = new Set(dropped.flatMap((item) => (item?.kind === "change" && item.entryId ? [item.entryId] : [])));
      undoStack.current = undoStack.current.filter((entry) => !lost.has(entry.id));
      redoStack.current = redoStack.current.filter((entry) => !lost.has(entry.id));
      const stale = error instanceof ApiError && error.status === 409;
      if (stale) {
        // Somebody else saved first: what was remembered no longer fits the draft.
        undoStack.current = [];
        redoStack.current = [];
      }
      for (const item of dropped) if (item !== job) settleJob(item, false);
      if (job.kind === "run") job.reject(error);
      else settleJob(job, false);
      if (live.current) setSaveState(stale ? "stale" : "failed");
      sync();
      // Either way, show what the server really holds now.
      void reload();
    },
    [reload, sync],
  );

  const drain = useCallback((): Promise<void> => {
    if (running.current) return running.current;
    const mine = generation.current;
    const loop = (async () => {
      while (queue.current.length > 0) {
        const base = server.current;
        if (!base || mine !== generation.current) return;
        const job = queue.current.shift()!;
        inflight.current = job;
        try {
          const result =
            job.kind === "run"
              ? await job.run(base)
              : await apiRef.current.update(campaignId, base.id, {
                  expectedRevision: base.revision,
                  idempotencyKey: keyRef.current(),
                  ...(job.change.selections ? { selections: job.change.selections } : {}),
                  ...(job.change.allocation ? { allocation: job.change.allocation } : {}),
                });
          if (mine !== generation.current) return;
          server.current = result.draft;
          inflight.current = null;
          if (job.kind === "run") job.resolve(result.draft);
          else settleJob(job, true);
          sync();
        } catch (error) {
          if (mine !== generation.current) return;
          fail(job, error);
          return;
        }
      }
      if (mine === generation.current && live.current && !busy()) setSaveState("saved");
    })();
    running.current = loop;
    void loop.finally(() => {
      if (running.current === loop) running.current = null;
      // A change that came in while the last save was finishing.
      if (mine === generation.current && queue.current.length > 0) void drain();
    });
    return loop;
  }, [campaignId, fail, sync]);

  const sendPending = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const job = pending.current;
    if (!job) return;
    pending.current = null;
    queue.current.push(job);
    void drain();
  }, [drain]);

  const enqueue = useCallback(
    (change: StudioChange, entryId: number | null): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        queue.current.push({ kind: "change", change, entryId, settle: [resolve] });
        if (live.current) setSaveState("saving");
        sync();
        void drain();
      }),
    [drain, sync],
  );

  const apply = useCallback(
    (change: StudioChange, label: string): Promise<boolean> => {
      const draft = local();
      if (!draft || (!change.selections && !change.allocation)) return Promise.resolve(false);
      if (changesNothing(draft, change)) return Promise.resolve(true);
      const abilitiesOnly = Boolean(change.allocation && !change.selections);
      const waiting = pending.current;
      if (abilitiesOnly && waiting) {
        // Another ability edit while the last one waits: save them as one.
        return new Promise<boolean>((resolve) => {
          waiting.change = { allocation: change.allocation };
          waiting.settle.push(resolve);
          const entry = undoStack.current.find((item) => item.id === waiting.entryId);
          if (entry) entry.after = { allocation: change.allocation };
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(sendPending, mergeDelay);
          sync();
        });
      }
      sendPending();
      const before = changeBefore(draft, change);
      let entryId: number | null = null;
      if (before) {
        entryId = nextEntry.current++;
        undoStack.current.push({ id: entryId, before, after: change, label });
      }
      redoStack.current = [];
      if (!abilitiesOnly) return enqueue(change, entryId);
      return new Promise<boolean>((resolve) => {
        pending.current = { kind: "change", change, entryId, settle: [resolve] };
        timer.current = setTimeout(sendPending, mergeDelay);
        if (live.current) setSaveState("saving");
        sync();
      });
    },
    [enqueue, local, mergeDelay, sendPending, sync],
  );

  const undo = useCallback(() => {
    const entry = undoStack.current.pop();
    if (!entry) return;
    redoStack.current.push(entry);
    const waiting = pending.current;
    if (waiting && waiting.entryId === entry.id) {
      // Never sent: dropping it is the undo.
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      pending.current = null;
      settleJob(waiting, true);
      if (live.current && !busy()) setSaveState("saved");
      sync();
      return;
    }
    sendPending();
    void enqueue(entry.before, null);
  }, [enqueue, sendPending, sync]);

  const redo = useCallback(() => {
    const entry = redoStack.current.pop();
    if (!entry) return;
    undoStack.current.push(entry);
    sendPending();
    void enqueue(entry.after, null);
  }, [enqueue, sendPending]);

  const flush = useCallback(async (): Promise<StudioDraft | null> => {
    sendPending();
    while (running.current) await running.current;
    return server.current;
  }, [sendPending]);

  const mutate = useCallback(
    (run: (draft: StudioDraft) => Promise<{ draft: StudioDraft }>): Promise<StudioDraft> => {
      if (!server.current) return Promise.reject(new Error("No draft is open"));
      sendPending();
      return new Promise<StudioDraft>((resolve, reject) => {
        queue.current.push({ kind: "run", run, resolve, reject });
        if (live.current) setSaveState("saving");
        void drain();
      });
    },
    [drain, sendPending],
  );

  const adopt = useCallback(
    (draft: StudioDraft) => {
      if (server.current?.id === draft.id && !busy()) server.current = draft;
      else if (server.current?.id !== draft.id) reset(draft);
      setStatus("ready");
      setSaveState("saved");
      sync();
    },
    [reset, sync],
  );

  const refresh = useCallback(async () => {
    await reload();
  }, [reload]);

  // Open the draft asked for; a draft the container just adopted is not read again.
  useEffect(() => {
    if (!draftId) {
      reset(null);
      setStatus("none");
      setSaveState("idle");
      sync();
      return;
    }
    if (server.current?.id === draftId) {
      setStatus("ready");
      return;
    }
    reset(null);
    sync();
    setStatus("loading");
    setSaveState("idle");
    const mine = generation.current;
    apiRef.current.get(campaignId, draftId).then(
      (draft) => {
        if (mine !== generation.current || !live.current) return;
        server.current = draft;
        setStatus("ready");
        sync();
      },
      (error: unknown) => {
        if (mine !== generation.current || !live.current) return;
        setStatus(error instanceof ApiError && (error.status === 404 || error.status === 403) ? "missing" : "failed");
      },
    );
  }, [campaignId, draftId, reset, sync]);

  // Leaving sends an ability edit that is still waiting, so nothing the player did is lost.
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (pending.current) sendPending();
    };
  }, [sendPending]);

  const draft = view.draft;
  const controller = useMemo<StudioController | null>(
    () =>
      draft && status === "ready"
        ? {
            draft,
            saveState,
            apply,
            undo,
            redo,
            canUndo: view.canUndo,
            canRedo: view.canRedo,
            refresh,
          }
        : null,
    [draft, status, saveState, apply, undo, redo, view.canUndo, view.canRedo, refresh],
  );

  return {
    draft: status === "ready" ? draft : null,
    status,
    saveState,
    controller,
    apply,
    undo,
    redo,
    canUndo: view.canUndo,
    canRedo: view.canRedo,
    refresh,
    adopt,
    flush,
    mutate,
  };
}

function settleJob(job: Job | null | undefined, ok: boolean) {
  if (!job) return;
  if (job.kind === "run") {
    if (!ok) job.reject(new Error("The draft was closed"));
    return;
  }
  for (const settle of job.settle.splice(0)) settle(ok);
}
