import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { SentenceBuilder } from "./useSentenceBuilder";

const WIDTH = 400;
const TALLEST = 340;

/** The choices above the input. The caret stays in the sentence, so typing on narrows the list. */
export function PieceList({
  id,
  builder,
  inputRef,
  children,
}: {
  id: string;
  builder: SentenceBuilder;
  inputRef: RefObject<HTMLElement>;
  /** Stands under the choices. */
  children?: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const { list, active } = builder;
  const builderRef = useRef(builder);
  builderRef.current = builder;

  const place = () => {
    const box = boxRef.current;
    const input = inputRef.current;
    if (!box || !input) return;
    const around = (input.closest(".table-composer-box") ?? input).getBoundingClientRect();
    const piece = input.querySelector('[data-active="true"]')?.getBoundingClientRect();
    const selection = document.getSelection();
    const caret =
      piece ??
      (selection?.rangeCount && input.contains(selection.anchorNode)
        ? selection.getRangeAt(0).getBoundingClientRect?.()
        : undefined);
    const width = Math.min(WIDTH, around.width);
    const start = caret?.left ? caret.left - 12 : around.left;
    const above = around.top - 14;
    box.style.width = `${width}px`;
    box.style.left = `${Math.max(around.left, Math.min(start, around.right - width))}px`;
    if (above >= 180) {
      box.style.top = "auto";
      box.style.bottom = `${window.innerHeight - around.top + 6}px`;
      box.style.maxHeight = `${Math.min(TALLEST, above)}px`;
    } else {
      box.style.bottom = "auto";
      box.style.top = `${around.bottom + 6}px`;
      box.style.maxHeight = `${Math.min(TALLEST, Math.max(140, window.innerHeight - around.bottom - 14))}px`;
    }
  };
  useLayoutEffect(place);
  useEffect(() => {
    const follow = () => place();
    window.addEventListener("resize", follow);
    window.visualViewport?.addEventListener("resize", follow);
    document.addEventListener("scroll", follow, true);
    const outside = (event: Event) => {
      const at = event.target as Node;
      if (!boxRef.current?.contains(at) && !inputRef.current?.contains(at)) builderRef.current.dismissList();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("resize", follow);
      window.visualViewport?.removeEventListener("resize", follow);
      document.removeEventListener("scroll", follow, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [inputRef]);
  useEffect(() => {
    document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [id, active, list]);

  if (!list) return null;
  const { replaces } = list;
  let group = "";
  return (
    // Pressing here must not take the caret out of the sentence.
    <div ref={boxRef} className="piece-list" onMouseDown={(event) => event.preventDefault()}>
      {list.choices.length > 0 ? (
        <ul id={id} role="listbox" aria-label="Choices">
          {list.choices.map((choice, index) => {
            const heading = choice.group !== group ? choice.group : null;
            group = choice.group;
            return [
              heading && (
                <li key={`group:${heading}`} role="presentation" className="piece-list-group">
                  {heading}
                </li>
              ),
              <li
                key={choice.id}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === active}
                onMouseMove={() => index !== active && builder.setActive(index)}
                onClick={() => builder.choose(choice)}
              >
                <strong>{choice.label}</strong> {choice.detail && <span>{choice.detail}</span>}
              </li>,
            ];
          })}
        </ul>
      ) : (
        <p>Nothing here fits. Write it in your own words.</p>
      )}
      {replaces && (
        <button type="button" onClick={() => builder.removePiece(list.span.start)}>
          {replaces.kind === "open" ? "Leave this gap out" : `Take out ${replaces.name}`}
        </button>
      )}
      {children}
    </div>
  );
}
