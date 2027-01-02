import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES } from "@velvet/contracts";
import type { StudioApi } from "./studioApi";
import {
  CURRENT_PREVIEW_KEY,
  type StudioCandidate,
  type StudioDraft,
  type StudioPreviewEntry,
  type StudioPreviewMap,
} from "./studioTypes";

export interface UsePreviewOptions {
  /** Wait this long (ms) after the last change of draft or candidates before asking. */
  delay?: number;
}

const EMPTY: StudioPreviewMap = new Map();

/** Up to 24 candidates with distinct keys, none of them the key kept for the draft as it is. */
export function previewCandidates(candidates: ReadonlyArray<StudioCandidate>): StudioCandidate[] {
  const seen = new Set<string>([CURRENT_PREVIEW_KEY]);
  const out: StudioCandidate[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.key)) continue;
    seen.add(candidate.key);
    out.push(candidate);
    if (out.length === MAX_CHARACTER_DRAFT_PREVIEW_CANDIDATES) break;
  }
  return out;
}

/**
 * The server's numbers for the draft as it is (under CURRENT_PREVIEW_KEY) and for each candidate change, asked in one
 * request `delay` ms after things settle. A newer question aborts the one before it, and the last answer stays on
 * screen until the next one arrives. Nothing here is worked out on the client.
 */
export function usePreview(
  api: Pick<StudioApi, "preview">,
  draft: Pick<StudioDraft, "id" | "campaignId" | "revision"> | null,
  candidates: ReadonlyArray<StudioCandidate>,
  options: UsePreviewOptions = {},
): StudioPreviewMap {
  const delay = options.delay ?? 250;
  const apiRef = useRef(api);
  apiRef.current = api;
  const [answer, setAnswer] = useState<{ draftId: string; map: StudioPreviewMap } | null>(null);

  const asked = useMemo(() => previewCandidates(candidates), [candidates]);
  const signature = JSON.stringify(asked);
  const latest = useRef(asked);
  latest.current = asked;

  const draftId = draft?.id ?? null;
  const campaignId = draft?.campaignId ?? null;
  const revision = draft?.revision ?? null;

  useEffect(() => {
    if (!draftId || !campaignId || revision === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const sent = latest.current;
      apiRef.current
        .preview(campaignId, draftId, { basedOnRevision: revision, candidates: sent }, { signal: controller.signal })
        .then(
          (response) => {
            if (controller.signal.aborted) return;
            const map = new Map<string, StudioPreviewEntry>();
            map.set(CURRENT_PREVIEW_KEY, response.current);
            for (const { key, ...entry } of response.candidates) map.set(key, entry);
            setAnswer({ draftId, map });
          },
          () => {
            // Aborted, stale or offline: keep what is on screen; the next change asks again.
          },
        );
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [draftId, campaignId, revision, signature, delay]);

  return answer && answer.draftId === draftId ? answer.map : EMPTY;
}
