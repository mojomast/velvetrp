import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { SHELL_WORDS, type Chip } from "./studioWords";

export interface OptionCard {
  value: string;
  title: string;
  /** One plain sentence. */
  line: string;
  /** After "Good if you like". */
  goodIf?: string;
  /** Numbers from the preview; empty while it loads. */
  chips?: Chip[];
  /** Anything more under the card, shown only while it is chosen. */
  detail?: ReactNode;
}

export interface OptionCardGroupProps {
  /** The id of the heading that names the group. */
  labelledBy: string;
  options: OptionCard[];
  value: string | null;
  /** The player chose this card. */
  onChange: (value: string) => void;
  /** The card under the pointer or the keyboard, or null when neither is on the group. */
  onPreview?: (value: string | null) => void;
  /** Enter on the chosen card: go on to the next step. */
  onConfirm?: () => void;
  /** Arrow keys check the next card at once, and choose it after this pause, so a run of presses is one change. */
  commitDelay?: number;
  disabled?: boolean;
  /** "compact" for two or three short choices side by side. */
  size?: "cards" | "compact";
}

const NEXT: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/** A radio group drawn as cards: one tab stop, arrows move and check, Space or a click chooses, Enter goes on. */
export function OptionCardGroup({
  labelledBy,
  options,
  value,
  onChange,
  onPreview,
  onConfirm,
  commitDelay = 400,
  disabled = false,
  size = "cards",
}: OptionCardGroupProps) {
  const base = useId();
  const [pending, setPending] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cards = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    setPending(null);
  }, [value]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const checked = pending ?? value;
  const focusable =
    checked !== null && options.some((option) => option.value === checked) ? checked : options[0]?.value;

  const commit = (next: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (disabled) return;
    if (next !== value) onChange(next);
    else setPending(null);
  };
  const stage = (next: string) => {
    setPending(next);
    onPreview?.(next);
    if (timer.current) clearTimeout(timer.current);
    if (commitDelay <= 0) commit(next);
    else timer.current = setTimeout(() => commit(next), commitDelay);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, current: string) => {
    if (disabled) return;
    const index = options.findIndex((option) => option.value === current);
    let target: number | null = null;
    if (event.key in NEXT) target = (index + NEXT[event.key]! + options.length) % options.length;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = options.length - 1;
    if (target !== null) {
      event.preventDefault();
      const next = options[target]!.value;
      cards.current.get(next)?.focus();
      stage(next);
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      commit(current);
    } else if (event.key === "Enter") {
      event.preventDefault();
      commit(current);
      onConfirm?.();
    }
  };

  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-disabled={disabled || undefined}
      className={`studio-cards studio-cards--${size}`}
      onMouseLeave={() => onPreview?.(null)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onPreview?.(null);
      }}
    >
      {options.map((option, index) => {
        const isChecked = option.value === checked;
        const lineId = `${base}-${index}-line`;
        const goodId = `${base}-${index}-good`;
        const titleId = `${base}-${index}-title`;
        const chipsId = `${base}-${index}-chips`;
        const hasChips = Boolean(option.chips && option.chips.length > 0);
        const described = [lineId, option.goodIf && goodId, hasChips && chipsId].filter(Boolean).join(" ");
        return (
          <div
            key={option.value}
            ref={(node) => {
              if (node) cards.current.set(option.value, node);
              else cards.current.delete(option.value);
            }}
            role="radio"
            aria-checked={isChecked}
            aria-labelledby={titleId}
            aria-describedby={described}
            tabIndex={option.value === focusable ? 0 : -1}
            className="studio-card"
            data-checked={isChecked || undefined}
            onClick={() => {
              cards.current.get(option.value)?.focus();
              commit(option.value);
            }}
            onKeyDown={(event) => onKeyDown(event, option.value)}
            onFocus={() => onPreview?.(option.value)}
            onMouseEnter={() => onPreview?.(option.value)}
          >
            <span className="studio-card__mark" aria-hidden="true" />
            <span id={titleId} className="studio-card__title">
              {option.title}
            </span>
            <span id={lineId} className="studio-card__line">
              {option.line}
            </span>
            {option.goodIf ? (
              <span id={goodId} className="studio-card__good">
                {SHELL_WORDS.goodIf} {option.goodIf}.
              </span>
            ) : null}
            {hasChips ? (
              <span id={chipsId} className="studio-chips">
                {option.chips!.map((chip) => (
                  <span key={chip.id} className="studio-chip">
                    {chip.text}
                  </span>
                ))}
              </span>
            ) : null}
            {isChecked && option.detail ? <span className="studio-card__detail">{option.detail}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
