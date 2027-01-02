import type { ReactNode } from "react";
import type { ChangeKind, SheetContextEntry, TurnRoll } from "@velvet/contracts";
import { ConversationText } from "./ConversationText";
import { useHeroStyle } from "./heroColors";
import { MechanicReceiptCard, type MechanicReceiptApi, type MechanicReceiptLink } from "./MechanicReceiptCard";
import { SentSheetContext } from "./SheetContextList";
import { useTurnReceipts } from "./turnReceipts";
import "./storyTurn.css";

const ROLL_WORDS: Record<TurnRoll["outcome"], string> = {
  success: "It works",
  partial: "It works, at a price",
  failure: "It goes wrong",
};

/** What the die said, as the players are told it. `fresh` lets it settle once, for a roll that has just been made. */
export function StoryRoll({ roll, fresh = false }: { roll: TurnRoll; fresh?: boolean }) {
  return (
    <p className="story-roll" data-outcome={roll.outcome} data-fresh={fresh}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <path d="M32 2 58 17v30L32 62 6 47V17Z" />
        <text x="32" y="41" textAnchor="middle">
          {roll.total}
        </text>
      </svg>
      <span className="story-roll-words">
        <strong>{ROLL_WORDS[roll.outcome]}</strong>{" "}
        <span>
          {roll.skill}, <span className="sr-only">rolled {roll.total}, </span>needed {roll.needed}
        </span>
      </span>
    </p>
  );
}

const CHANGE_ICONS: Record<ChangeKind, string> = {
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 8 0 0 1 16 0",
  companion:
    "M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 21a7 7 0 0 1 14 0M16 4.500a4 4 0 0 1 0 7M18 14.500a7 7 0 0 1 4 6.500",
  place: "M12 21s7-6.500 7-12a7 7 0 1 0-14 0c0 5.500 7 12 7 12Zm0-9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z",
  item: "M4 9h16v11H4V9Zm4 0V7a4 4 0 0 1 8 0v2M4 13h16",
  money:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm3-12c-1-1.300-5.500-1.600-5.500.800s5.500 1.600 5.500 4.200-4.800 2.300-6 .600M12 6v12",
  wound: "M12 3s6 7 6 11.500a6 6 0 0 1-12 0C6 10 12 3 12 3Z",
  fight: "m4 20 11-11m-3-3 6 6M17 3l4 4-6 2-2-2 4-4Z",
  law: "M12 4v16m-5 0h10M5 7h14M5 7l-3 7h6L5 7Zm14 0-3 7h6l-3-7Z",
  aim: "M6 21V4m0 0h12l-3 4 3 4H6",
  clue: "M15.500 10.500a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM14 14l6 6",
  time: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3.500 2",
  world: "M12 3l2.500 6.500L21 12l-6.500 2.500L12 21l-2.500-6.500L3 12l6.500-2.500L12 3Z",
};

/** Longer than this it is a sentence to read, not a label to glance at. */
const CHIP_LENGTH = 56;

/** What a turn changed. Short ones are chips, long ones lines of their own; the icon only says what kind it is. */
export function StoryChanges({
  changes,
  kinds,
}: {
  changes: readonly string[] | undefined;
  kinds: readonly ChangeKind[] | undefined;
}) {
  if (!changes?.length) return null;
  return (
    <ul className="story-changes" aria-label="What changed">
      {changes.map((change, index) => {
        const kind = kinds?.[index] ?? "world";
        return (
          <li key={index} data-kind={kind} data-long={change.length > CHIP_LENGTH}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={CHANGE_ICONS[kind]} />
            </svg>
            <span>{change}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** A hero's own words, in the colour that is theirs everywhere on the screen. */
export function HeroWords({
  identity,
  name,
  text,
  sheetContext,
  kind = "action",
}: {
  identity: string;
  name: string;
  text: string;
  sheetContext?: readonly SheetContextEntry[];
  kind?: "action" | "dialogue";
}) {
  return (
    <div className="story-hero" style={useHeroStyle(identity)}>
      <strong className="conversation-speaker">{name}</strong>
      <ConversationText text={text} kind={kind} />
      <SentSheetContext entries={sheetContext} />
    </div>
  );
}

export interface StoryTurnProps {
  actorId: string;
  name: string;
  words: string;
  sheetContext?: readonly SheetContextEntry[];
  roll?: TurnRoll;
  /** The reply, or what stands in its place while it is on its way. */
  children: ReactNode;
  changes?: readonly string[];
  changeKinds?: readonly ChangeKind[];
  links: readonly MechanicReceiptLink[];
  receipts?: { campaignId: string; api: MechanicReceiptApi };
  /** This turn happened while the page was open, so its roll may settle. */
  fresh: boolean;
  tools?: ReactNode;
  /** Where the turn was told, when that is not where the viewer's hero was; only when others play here. */
  placeTag?: string | null;
}

/** One turn: who, what they do, the roll, the reply and what it changed. The same while it is still being told. */
export function StoryTurn({
  actorId,
  name,
  words,
  sheetContext,
  roll,
  children,
  changes,
  changeKinds,
  links,
  receipts,
  fresh,
  tools,
  placeTag,
}: StoryTurnProps) {
  const read = useTurnReceipts(links, receipts);
  const shownRoll = roll ?? read.roll;
  const details = read.more && receipts;
  return (
    <article className="story-turn">
      {placeTag && (
        <p className="story-place-tag">
          <span className="sr-only">Elsewhere, </span>At {placeTag}
        </p>
      )}
      <HeroWords identity={actorId} name={name} text={words} sheetContext={sheetContext} />
      {shownRoll && <StoryRoll roll={shownRoll} fresh={fresh} />}
      {children}
      <StoryChanges changes={changes} kinds={changeKinds} />
      {(details || tools) && (
        <div className="story-turn-more" aria-live="off">
          {details && (
            // Opened at the end of the page, the numbers would otherwise be below it.
            <details onToggle={(event) => event.currentTarget.scrollIntoView?.({ block: "nearest" })}>
              <summary>Details</summary>
              <MechanicReceiptCard campaignId={receipts.campaignId} links={links} api={receipts.api} compact plain />
            </details>
          )}
          {tools}
        </div>
      )}
    </article>
  );
}
