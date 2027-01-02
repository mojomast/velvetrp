import { useEffect, useState, type ReactNode } from "react";
import "./tableNotice.css";

export interface TableNoticeItem {
  /** Changes when the notice says something new, so that a dismissed one does not come back by itself. */
  id: string;
  content: ReactNode;
  tone?: "alert" | "quiet";
  /** Brings its own frame, heading and live messages. */
  bare?: boolean;
  /** Set where nothing is lost when the player waves it away. */
  dismissible?: boolean;
  /** Takes the cause away, so that the same thing can be said when it happens again. */
  onDismiss?: () => void;
  /** Already read out by a live region that stays on the page: the notice is only there to be seen, not said twice. */
  announced?: boolean;
}

/** True once something has gone on for so long that the player should hear of it. */
export function useLasting(active: boolean, milliseconds: number): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    setLasting(false);
    if (!active) return;
    const timer = setTimeout(() => setLasting(true), milliseconds);
    return () => clearTimeout(timer);
  }, [active, milliseconds]);
  return active && lasting;
}

/** One notice at a time: the first in the list that is still wanted. The caller puts the most urgent first. */
export function TableNotice({ items }: { items: readonly TableNoticeItem[] }) {
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const item = items.find(({ id }) => !dismissed.includes(id));
  if (!item) return null;
  if (item.bare) return <div key={item.id}>{item.content}</div>;
  return (
    <div className="table-notice" key={item.id} data-tone={item.tone ?? "quiet"}>
      <div
        className="table-notice-words"
        role={item.announced ? undefined : item.tone === "alert" ? "alert" : "status"}
      >
        {item.content}
      </div>
      {item.dismissible && (
        <button
          type="button"
          className="table-notice-close"
          aria-label="Dismiss this notice"
          onClick={() => {
            if (item.onDismiss) item.onDismiss();
            else setDismissed((current) => [...current, item.id]);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      )}
    </div>
  );
}
