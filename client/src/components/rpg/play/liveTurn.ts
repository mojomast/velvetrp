import type {
  AdventureTurnGetResponse,
  AdventureTurnStreamEvent,
  AdventureTurnTranscriptEntry,
} from "@velvet/contracts";
import type { ChatMessage } from "../../../api";

/** A room that opens with a scene and perhaps a hero's line, and no player's words, starts a story, not a chat log. */
export const isAuthoredOpening = (messages: readonly ChatMessage[]): boolean =>
  messages[0]?.role === "system" && !messages.some((message) => message.role === "user");

/** What the delivery so far says about the turn under way, or about the latest one before its history arrives. */
export function readLiveTurn(
  liveEvents: readonly AdventureTurnStreamEvent[],
  current: AdventureTurnGetResponse | null,
  transcript: readonly AdventureTurnTranscriptEntry[],
) {
  const latest = [...liveEvents].reverse();
  const started = latest.find((event) => event.type === "turn_started");
  const activeTurn = started?.type === "turn_started" ? started.payload.turn : (current?.turn ?? null);
  const represented = Boolean(
    activeTurn &&
    transcript.some((entry) => entry.turnId === activeTurn.turnId || entry.turnId === activeTurn.priorTurnId),
  );
  // The last turn read may be an earlier one: its text is no reply to this one.
  const settledText = current?.turn.turnId === activeTurn?.turnId ? (current?.narrationStatus.text ?? "") : "";
  const narration =
    liveEvents
      .filter((event) => event.type === "narration_delta")
      .map((event) => event.payload.text)
      .join("") || (represented ? "" : settledText);
  const terminal = latest.find((event) => event.type === "terminal");
  // A preview is shown only until any authoritative text or a terminal event exists for this turn.
  const latestPreview = latest.find((event) => event.type === "narration_preview");
  const settled =
    terminal !== undefined || liveEvents.some((event) => event.type === "narration_delta") || settledText !== "";
  const latestStatus = latest.find((event) => event.type === "agent_status");
  const confirmation = latest.find((event) => event.type === "confirmation_required");
  return {
    activeTurn,
    represented,
    narration,
    preview: !settled && latestPreview?.type === "narration_preview" ? latestPreview.payload.text : "",
    proposals: liveEvents.filter((event) => event.type === "tool_proposed").map((event) => event.payload.proposal),
    receipts: liveEvents
      .filter((event) => event.type === "mechanics_committed")
      .flatMap((event) => event.payload.receipts),
    choices: liveEvents.filter((event) => event.type === "choice").flatMap((event) => event.payload.choices),
    awaiting: confirmation?.type === "confirmation_required" ? confirmation.payload.proposalIds.length : 0,
    outcome: terminal?.type === "terminal" ? terminal.payload.outcome : null,
    status: latestStatus?.type === "agent_status" ? latestStatus.payload.status : null,
  };
}
