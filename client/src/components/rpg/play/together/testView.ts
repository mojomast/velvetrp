import type { TableView } from "@velvet/contracts";

type Member = TableView["party"][number];

export const member = (over: Partial<Member> & Pick<Member, "actorId" | "name">): Member => ({
  you: false,
  playedBy: null,
  place: "Harbor Docks",
  health: null,
  conditions: [],
  acting: false,
  companion: null,
  ...over,
});

/** A table for Sam's hero Wren at the docks, with whoever else is given. */
export const tableOf = (others: Member[] = [], over: Partial<TableView> = {}): TableView => ({
  scene: { place: "Harbor Docks", description: null, look: "water" },
  time: null,
  here: [],
  followers: [],
  party: [member({ actorId: "wren", name: "Wren Tallow", you: true, playedBy: "Sam" }), ...others],
  aims: [],
  clocks: [],
  wanted: [],
  fight: null,
  ideas: [],
  at: "2030-01-01T00:00:00.000Z",
  ...over,
});

export const mira = (over: Partial<Member> = {}) =>
  member({ actorId: "mira", name: "Mira Vale", playedBy: "Kim", ...over });
