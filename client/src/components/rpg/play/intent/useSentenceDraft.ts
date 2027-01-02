import { useMemo, useState } from "react";
import { sheetContextSchema } from "@velvet/contracts";
import { EMPTY_SENTENCE, plainSentence, readSentence, withEntries, type Sentence } from "./sentence";
import { kindOfReference } from "./pickables";

const draftKey = (version: 1 | 2, scope: string) => `velvet.action-draft.v${version}:${scope}`;
const lastKey = (scope: string) => `velvet.last-action.v1:${scope}`;

function read<T>(key: string, parse: (value: unknown) => T | null): T | null {
  try {
    return parse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
  } catch {
    // Storage is optional; the draft in memory still works.
    return null;
  }
}
function write(key: string, value: unknown): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* best effort */
  }
}
/** A draft from before the pieces stood in the sentence: words, and beside them what went with them. */
function readOldDraft(value: unknown): Sentence | null {
  const draft = value as { declaration?: unknown; context?: unknown } | null;
  if (typeof draft?.declaration !== "string" || draft.declaration.length > 8_000) return null;
  const context = sheetContextSchema.safeParse(draft.context);
  return withEntries(plainSentence(draft.declaration), context.success ? context.data : [], kindOfReference);
}

/** The sentence somebody is writing, kept for each hero and room in this tab, and the last one they sent. */
export function useSentenceDraft(campaignId: string, sessionId: string, actorId: string) {
  const scope = JSON.stringify([campaignId, sessionId, actorId]);
  const restored = useMemo(
    () => ({
      sentence:
        read(draftKey(2, scope), readSentence) ??
        read(draftKey(1, scope), readOldDraft) ??
        (EMPTY_SENTENCE as Sentence),
      last: read(lastKey(scope), readSentence),
    }),
    [scope],
  );
  const [drafts, setDrafts] = useState<Record<string, { sentence: Sentence; last: Sentence | null }>>({});
  const current = drafts[scope] ?? restored;
  const update = (change: Partial<typeof current>) =>
    setDrafts((previous) => ({ ...previous, [scope]: { ...(previous[scope] ?? restored), ...change } }));
  return {
    scope,
    sentence: current.sentence,
    setSentence(sentence: Sentence) {
      if (actorId) write(draftKey(2, scope), sentence.text ? sentence : null);
      write(draftKey(1, scope), null);
      update({ sentence });
    },
    last: current.last,
    setLast(last: Sentence) {
      if (actorId) write(lastKey(scope), last);
      update({ last });
    },
  };
}
