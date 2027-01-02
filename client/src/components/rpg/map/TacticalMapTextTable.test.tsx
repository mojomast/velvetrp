import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TacticalMapTextTable } from "./TacticalMapTextTable";
import type { TacticalMapPoint, TacticalMapProjection } from "./models";

const projection: TacticalMapProjection = {
  mapId: "table",
  width: 2,
  height: 1,
  grid: { kind: "square", feetPerCell: 5 },
  tiles: [
    { position: { x: 0, y: 0 }, terrain: "floor", visibility: "visible" },
    { position: { x: 1, y: 0 }, terrain: "water", visibility: "explored" },
  ],
  tokens: [
    {
      tokenId: "hero",
      label: "Visible Hero",
      position: { x: 0, y: 0 },
      footprint: { width: 1, height: 1 },
      disposition: "friendly",
    },
  ],
  authoritativePath: [],
  reachable: [],
};

/** Same data, but reading `tiles` (which only the table's render does) bumps `reads`. */
function countingProjection() {
  const counter = { reads: 0 };
  const counted = {
    ...projection,
    get tiles() {
      counter.reads += 1;
      return projection.tiles;
    },
  } as TacticalMapProjection;
  return { counted, counter };
}

interface HarnessProps {
  readonly tick: number;
  readonly data: TacticalMapProjection;
  readonly onSelect: (point: TacticalMapPoint) => void;
}

/** A parent that re-renders with changing state, like a pan or zoom update in the map. */
function Harness({ tick, data, onSelect }: HarnessProps) {
  return (
    <div data-tick={tick}>
      <TacticalMapTextTable projection={data} label="Map of this place" onSelect={onSelect} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TacticalMapTextTable", () => {
  it("R-MAP-12 E1 parent re-renders with the same projection and stable onSelect do not re-render the table", () => {
    const { counted, counter } = countingProjection();
    const onSelect = vi.fn();
    const { rerender } = render(<Harness tick={0} data={counted} onSelect={onSelect} />);
    const afterMount = counter.reads;
    expect(afterMount).toBeGreaterThan(0);

    rerender(<Harness tick={1} data={counted} onSelect={onSelect} />);
    rerender(<Harness tick={2} data={counted} onSelect={onSelect} />);
    rerender(<Harness tick={3} data={counted} onSelect={onSelect} />);
    expect(counter.reads - afterMount).toBe(0);

    // Control: a new projection does render the table, so the count above is measuring something.
    const { counted: next, counter: nextCounter } = countingProjection();
    rerender(<Harness tick={4} data={next} onSelect={onSelect} />);
    expect(nextCounter.reads).toBeGreaterThan(0);
  });

  it("keeps the text-equivalent markup and reports cell selection by point", () => {
    const onSelect = vi.fn();
    render(<TacticalMapTextTable projection={projection} label="Map of this place" onSelect={onSelect} />);
    expect(screen.getByRole("table", { name: "Map of this place as a list" })).toBeTruthy();
    expect(screen.getByText("The squares you know, and who is on them")).toBeTruthy();
    expect(screen.getByText("Visible Hero")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "2, 1" }));
    expect(onSelect).toHaveBeenCalledWith({ x: 1, y: 0 });
  });
});
