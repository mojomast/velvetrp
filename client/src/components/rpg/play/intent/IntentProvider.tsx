import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HeroHuesContext } from "../heroColors";
import { intentOptions, type Pickable } from "./pickables";
import { IntentContext, toolsOf } from "./useIntent";
import type { SentenceBuilder } from "./useSentenceBuilder";
import "./intent.css";

/** What is being dragged now. A drag has one source and one end, whatever the page draws meanwhile. */
let dragged: Pickable | null = null;
export const draggedPiece = (): Pickable | null => dragged;

const EDGE = 8;
/** Beside what was pressed: under it where there is room, else above, and never outside the window. */
export function placeBeside(menu: HTMLElement, anchor: DOMRect): void {
  const { width, height } = menu.getBoundingClientRect();
  const under = anchor.bottom + 6;
  const top = under + height <= window.innerHeight - EDGE ? under : Math.max(EDGE, anchor.top - 6 - height);
  menu.style.top = `${Math.min(top, Math.max(EDGE, window.innerHeight - EDGE - height))}px`;
  menu.style.left = `${Math.max(EDGE, Math.min(anchor.left, window.innerWidth - EDGE - width))}px`;
}

function IntentMenu({
  target,
  anchor,
  onChoose,
  onClose,
}: {
  target: Pickable;
  anchor: HTMLElement;
  onChoose: (intent: ReturnType<typeof intentOptions>[number]["id"]) => void;
  onClose: (giveFocusBack: boolean) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    const menu = menuRef.current!;
    placeBeside(menu, anchor.getBoundingClientRect());
    menu.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [anchor, target]);
  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) closeRef.current(false);
    };
    const away = () => closeRef.current(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", away);
    };
  }, []);
  return (
    <div
      ref={menuRef}
      className="intent-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
          return;
        }
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
        const now = items.findIndex((item) => item === document.activeElement);
        const next =
          event.key === "ArrowDown"
            ? (now + 1) % items.length
            : event.key === "ArrowUp"
              ? (now + items.length - 1) % items.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : event.key.length === 1 && event.key !== " "
                    ? items.findIndex((item) => item.textContent?.toLowerCase().startsWith(event.key.toLowerCase()))
                    : -1;
        if (next < 0) return;
        event.preventDefault();
        items[next]?.focus();
      }}
    >
      <p id={`${id}-name`}>
        <strong>{target.name}</strong> {target.detail && <span>{target.detail}</span>}
      </p>
      <div role="menu" aria-labelledby={`${id}-name`}>
        {intentOptions(target).map(({ id: intent, label, hint }) => (
          <button type="button" role="menuitem" tabIndex={-1} key={intent} onClick={() => onChoose(intent)}>
            {label}
            {hint && <small> {hint}</small>}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Around the whole play screen: joins what can be pressed anywhere with the sentence at its foot. */
export function IntentProvider({
  builder,
  ready,
  hues,
  children,
}: {
  builder: SentenceBuilder;
  ready: boolean;
  /** The colours of the party; pieces wear them too. */
  hues: ReadonlyMap<string, number>;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ target: Pickable; anchor: HTMLElement; onPicked?: () => void } | null>(null);
  builder.enabledRef.current = ready;
  const tools = toolsOf(
    builder,
    ready,
    (target, anchor, onPicked) => setMenu({ target, anchor, onPicked }),
    (target) => {
      dragged = target;
    },
  );
  useEffect(() => {
    if (!ready) setMenu(null);
  }, [ready]);
  useEffect(() => {
    const end = () => {
      dragged = null;
    };
    document.addEventListener("dragend", end);
    return () => document.removeEventListener("dragend", end);
  }, []);
  return (
    <HeroHuesContext.Provider value={hues}>
      <IntentContext.Provider value={{ ...tools, builder }}>
        {children}
        {menu &&
          createPortal(
            <IntentMenu
              target={menu.target}
              anchor={menu.anchor}
              onChoose={(intent) => {
                setMenu(null);
                // On a phone the input is not focused, so the focus goes back to where the player was.
                menu.anchor.focus({ preventScroll: true });
                menu.onPicked?.();
                tools.write(menu.target, intent);
              }}
              onClose={(giveFocusBack) => {
                setMenu(null);
                if (giveFocusBack) menu.anchor.focus({ preventScroll: true });
              }}
            />,
            // A sheet over the page lies above everything outside it, so the menu goes inside.
            menu.anchor.closest<HTMLElement>("dialog[open]") ?? document.body,
          )}
      </IntentContext.Provider>
    </HeroHuesContext.Provider>
  );
}
