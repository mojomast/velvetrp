import { fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import type { PlaySheet, TableView } from "@velvet/contracts";
import { IntentProvider } from "./IntentProvider";
import { useSentenceBuilder, type SentenceBuilder } from "./useSentenceBuilder";

/** For tests: a play screen's worth of sentence around whatever is tested. */
export function IntentHarness({
  sheet = null,
  view = null,
  ready = true,
  actorId = "wren",
  onBuilder,
  children,
}: {
  sheet?: PlaySheet | null;
  view?: TableView | null;
  ready?: boolean;
  actorId?: string;
  onBuilder?: (builder: SentenceBuilder) => void;
  children: ReactNode;
}) {
  const builder = useSentenceBuilder({ campaignId: "c", sessionId: "s", actorId, sheet, view });
  onBuilder?.(builder);
  return (
    <IntentProvider builder={builder} ready={ready} hues={new Map()}>
      {children}
    </IntentProvider>
  );
}

/** Writes over everything in the input, as the browser would. */
export function writeWords(input: HTMLElement, words: string): void {
  input.focus();
  input.textContent = words;
  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  fireEvent.input(input, { inputType: "insertText" });
}
