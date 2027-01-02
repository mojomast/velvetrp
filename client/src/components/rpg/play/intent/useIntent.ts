import { createContext, useContext, type DragEvent, type MouseEvent } from "react";
import type { PlaySheet } from "@velvet/contracts";
import {
  intentOptions,
  personTarget,
  placeTarget,
  type IntentOption,
  type IntentTarget,
  type Pickable,
} from "./pickables";
import type { IntentId } from "./sentenceStarts";
import type { SentenceBuilder } from "./useSentenceBuilder";

export const DRAG_TYPE = "application/x-velvet-piece";

export interface IntentTools {
  /** False for somebody who only watches: then there is nothing to press, and names are plain text. */
  plays: boolean;
  /** False while nothing can be written, such as during a turn. What can be pressed stays, and does nothing. */
  ready: boolean;
  /** The sheet of the hero being played, null until it is read. It is read again after every turn. */
  sheet: PlaySheet | null;
  /** Somebody by the name the screen shows, and a place by its name. */
  person: (name: string) => Pickable;
  place: (name: string) => Pickable;
  /** What can be done with it now, the most likely first; the last one only mentions it. */
  intentsFor: (target: IntentTarget) => IntentOption[];
  /** Writes the beginning of a sentence for it, at the caret. Nothing is sent. */
  write: (target: IntentTarget, intent: IntentId) => void;
  /** True while the sentence has a gap that this would fill. */
  fits: (target: IntentTarget) => boolean;
  /** Fills that gap. False when there is none: then show the intents. */
  fill: (target: IntentTarget) => boolean;
  /**
   * Fills the gap, or else opens the menu of intents beside the element that was pressed. `onPicked` is called just
   * before something is written: a sheet or drawer that covers the input closes itself there.
   */
  press: (target: IntentTarget, anchor: HTMLElement, onPicked?: () => void) => void;
  /** Everything a button needs: press, drag onto the input, and the words for a screen reader's "has a menu". */
  bind: (
    target: IntentTarget,
    onPicked?: () => void,
  ) => {
    onClick: (event: MouseEvent<HTMLElement>) => void;
    "aria-haspopup": "menu";
    "aria-disabled": true | undefined;
    draggable: boolean;
    onDragStart: (event: DragEvent<HTMLElement>) => void;
    "data-fits": true | undefined;
  };
}

export interface IntentContextValue extends IntentTools {
  builder: SentenceBuilder;
}
export const IntentContext = createContext<IntentContextValue | null>(null);

/** Outside a play screen everything is quietly unavailable, so that a part can be shown and tested alone. */
const NOWHERE: IntentTools = {
  plays: false,
  ready: false,
  sheet: null,
  person: (name) => personTarget(name, EMPTY_INDEX),
  place: (name) => placeTarget(name, EMPTY_INDEX),
  intentsFor: () => [],
  write: () => {},
  fits: () => false,
  fill: () => false,
  press: () => {},
  bind: () => ({
    onClick: () => {},
    "aria-haspopup": "menu",
    "aria-disabled": undefined,
    draggable: false,
    onDragStart: () => {},
    "data-fits": undefined,
  }),
};
const EMPTY_INDEX = { sheet: null, view: null, people: [], places: [], own: [], byKey: new Map<string, Pickable>() };

/**
 * Puts what is pressed on the screen into the sentence the player writes. For anything inside the play screen:
 *
 *   const intent = useIntent();
 *   <button type="button" {...intent.bind(intent.person(member.name))}>{member.name}</button>   // a person
 *   <button type="button" {...intent.bind(weapon)}>{weapon.name}</button>                       // an entry of the play sheet
 *
 * `bind` is the whole of it: a press fills a gap in the sentence if one fits, and opens a menu of intents if none does.
 * A part that shows the intents itself, such as the rows of the character sheet, does it by hand:
 *
 *   onClick={() => { if (!intent.fill(weapon)) setOpenRow(id); }}
 *   {intent.intentsFor(weapon).map(({ id, label, hint }) => <button onClick={() => intent.write(weapon, id)}>…)}
 *
 * Give play sheet entries as they come from the server ({ pick, can, … }); never build a reference by hand. While
 * `ready` is false a bound button stays and does nothing. `data-fits` is set while pressing would fill a gap.
 */
export function useIntent(): IntentTools {
  return useContext(IntentContext) ?? NOWHERE;
}
/** For the parts of the sentence builder itself; null outside a play screen. */
export const useIntentContext = (): IntentContextValue | null => useContext(IntentContext);

export function toolsOf(
  builder: SentenceBuilder,
  ready: boolean,
  openMenu: (target: Pickable, anchor: HTMLElement, onPicked?: () => void) => void,
  onDrag: (target: Pickable | null) => void,
): IntentTools {
  const { resolve } = builder;
  const press: IntentTools["press"] = (target, anchor, onPicked) => {
    if (!ready) return;
    const item = resolve(target);
    if (!builder.fits(item)) return openMenu(item, anchor, onPicked);
    onPicked?.();
    builder.fill(item);
  };
  return {
    plays: builder.actorId !== "",
    ready,
    sheet: builder.index.sheet,
    person: (name) => personTarget(name, builder.index),
    place: (name) => placeTarget(name, builder.index),
    intentsFor: (target) => intentOptions(resolve(target)),
    write: (target, intent) => builder.write(resolve(target), intent),
    fits: (target) => builder.fits(resolve(target)),
    fill: (target) => builder.fill(resolve(target)),
    press,
    bind: (target, onPicked) => ({
      onClick: (event) => press(target, event.currentTarget, onPicked),
      "aria-haspopup": "menu",
      "aria-disabled": !ready || undefined,
      draggable: ready,
      onDragStart: (event) => {
        const item = resolve(target);
        event.dataTransfer.setData("text/plain", item.name);
        event.dataTransfer.setData(DRAG_TYPE, item.name);
        event.dataTransfer.effectAllowed = "copy";
        onDrag(item);
      },
      "data-fits": (ready && builder.fits(resolve(target))) || undefined,
    }),
  };
}
