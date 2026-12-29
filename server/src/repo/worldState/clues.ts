/**
 * Clues and second chances. A clue the hero failed to find is kept, offered again whenever they look another way,
 * and turns up by itself if they never do. What was missed is read from the failed attempts of the visible
 * timeline, and what was found from the world's facts, so a rewind takes both back.
 */
import type DatabaseDriver from "better-sqlite3";
import type { AttemptClue, WorldEffect } from "@velvet/contracts";
import { timelineLineage, visibleTurnSql } from "../campaign/timelineLineage.js";
import { isAutonomousCampaign } from "../encounter/enemyTactics.js";
import { publicStorySourceSql } from "../storyDisclosure.js";
import { worldSlug } from "./worldEffects.js";
import { publicNameOf } from "./worldStateNames.js";

export const MAX_CLUE_CHARS = 280;
/** Turns the hero has to find another way before the clue finds them. */
export const TURNS_BEFORE_CLUE_RETURNS = 4;
const MAX_STORY_CLUES = 5;
const MAX_MISSED_CLUES = 4;
const MISSED_LOOKBACK = 40;
const CLUE = "clue-";
const LATE_CLUE = "found-late-";

export interface OpenClue {
  clueId: string;
  text: string;
  /** Where the prepared adventure puts it. */
  place?: string;
  /** Set once a roll failed to find it. */
  missed?: { turnId: string; locationId: string | null; whileTrying: string; turnsAgo: number };
  /** Set when it belongs to the prepared story. */
  story?: {
    storylineId: string;
    revision: number;
    /** Scenes that finding it opens. */
    opens: string[];
  };
}
/** What a failed attempt leaves in its result, so the clue can come back. */
export interface MissedClue {
  text: string;
  storyClueId: string | null;
  locationId: string | null;
}

const clip = (text: string) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= MAX_CLUE_CHARS ? flat : `${flat.slice(0, MAX_CLUE_CHARS - 1).replace(/\s+\S*$/u, "")}…`;
};
export const sameClue = (left: string, right: string) =>
  clip(left).toLocaleLowerCase("en-US") === clip(right).toLocaleLowerCase("en-US");

const wordsOf = (text: string) => new Set(text.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}]{4,}/gu) ?? []);
/** Whether two sentences say the same thing in slightly different words. */
export function retells(left: string, right: string): boolean {
  if (sameClue(left, right)) return true;
  const [short, long] = [wordsOf(left), wordsOf(right)].sort((a, b) => a.size - b.size) as [Set<string>, Set<string>];
  return short.size >= 5 && [...short].filter((word) => long.has(word)).length / short.size >= 0.6;
}

export const isClueFact = (predicate: string) => predicate.startsWith(CLUE) || predicate.startsWith(LATE_CLUE);
/** How a found clue is told to the players. */
export const clueSummary = (predicate: string, text: string): string =>
  predicate.startsWith(LATE_CLUE) ? `Something missed earlier comes to light: ${text}` : `Clue found: ${text}`;

/** A clue is about the whole story, so it is never tied to a place or person that may be hidden or gone. */
export const clueFact = (campaignId: string, text: string, late = false): WorldEffect => ({
  kind: "fact.set",
  subjectKind: "campaign",
  subjectId: campaignId,
  predicate: `${late ? LATE_CLUE : CLUE}${worldSlug(clip(text), 44)}`,
  value: clip(text),
  visibility: "public",
  significance: "major",
});

interface StoryClue extends OpenClue {
  story: NonNullable<OpenClue["story"]>;
  locationId: string | null;
}

/**
 * Prepared clues nobody has found, whose scene is open or could be opened now. An open scene's clues may turn up
 * anywhere; finding any other means going where it lies, and opens its scene.
 */
function storyClues(db: DatabaseDriver.Database, campaignId: string): StoryClue[] {
  const rows = db
    .prepare(
      `SELECT clue.clue_id id,clue.storyline_id storylineId,clue.title,clue.content,clue.reveal_threshold threshold,
        (SELECT revision FROM story_campaign_revisions_v34 WHERE campaign_id=clue.campaign_id) revision,
        (SELECT origin.server_resource_id FROM campaign_generation_accepted_artifacts_v52 artifact
          JOIN campaign_generation_accepted_artifacts_v52 origin ON origin.campaign_id=artifact.campaign_id
            AND origin.artifact_kind='location'
            AND origin.artifact_key=json_extract(artifact.canonical_json,'$.locationKey')
          WHERE artifact.campaign_id=clue.campaign_id AND artifact.server_resource_id=clue.clue_id LIMIT 1) locationId
      FROM story_clues_v34 clue WHERE clue.campaign_id=? AND ${publicStorySourceSql("clue", "clue_id")}
        AND NOT EXISTS(SELECT 1 FROM story_discoveries_v34 found WHERE found.campaign_id=clue.campaign_id
          AND found.storyline_id=clue.storyline_id AND found.clue_id=clue.clue_id)
      ORDER BY clue.clue_id`,
    )
    .all(campaignId) as {
    id: string;
    storylineId: string;
    title: string;
    content: string;
    threshold: number;
    revision: number;
    locationId: string | null;
  }[];
  const sources = db.prepare(
    `SELECT source.target_id id,CASE
        WHEN source.source_kind='plot-point' THEN CASE WHEN EXISTS(SELECT 1 FROM story_plot_point_answers_v34 answer
          WHERE answer.campaign_id=source.campaign_id AND answer.storyline_id=source.storyline_id
            AND answer.plot_point_id=source.target_id) THEN 'open' ELSE 'shut' END
        WHEN NOT ${publicStorySourceSql("source", "target_id")} THEN 'shut'
        WHEN state.status<>'hidden' THEN 'open'
        WHEN node.reveal_threshold=0 AND NOT EXISTS(SELECT 1 FROM story_edges_v34 edge
          JOIN story_node_state_v34 before ON before.campaign_id=edge.campaign_id
            AND before.storyline_id=edge.storyline_id AND before.node_id=edge.from_node_id
          WHERE edge.campaign_id=source.campaign_id AND edge.storyline_id=source.storyline_id
            AND edge.to_node_id=source.target_id AND edge.kind='requires' AND before.status<>'resolved')
          THEN 'ready' ELSE 'shut' END state
      FROM story_clue_sources_v34 source
      LEFT JOIN story_nodes_v34 node ON node.campaign_id=source.campaign_id AND node.storyline_id=source.storyline_id
        AND node.node_id=source.target_id
      LEFT JOIN story_node_state_v34 state ON state.campaign_id=source.campaign_id
        AND state.storyline_id=source.storyline_id AND state.node_id=source.target_id
      WHERE source.campaign_id=? AND source.storyline_id=? AND source.clue_id=? ORDER BY source.source_id`,
  );
  return rows.flatMap((row): StoryClue[] => {
    const states = sources.all(campaignId, row.storylineId, row.id) as { id: string; state: string }[];
    const open = states.filter((source) => source.state === "open").length;
    const ready = states.filter((source) => source.state === "ready").map((source) => source.id);
    const short = Math.max(0, row.threshold - open);
    if (short > ready.length) return [];
    const place = row.locationId ? publicNameOf(db, campaignId, "location", row.locationId) : null;
    return [
      {
        clueId: row.id,
        text: clip(row.content || row.title),
        ...(place && !place.hidden ? { place: place.name } : {}),
        locationId: row.locationId,
        story: { storylineId: row.storylineId, revision: row.revision, opens: ready.slice(0, short) },
      },
    ];
  });
}

/** Clues still to be found by a hero standing here, missed ones first and the longest missed foremost. */
export function openClues(
  db: DatabaseDriver.Database,
  campaignId: string,
  sessionId: string,
  here: string | null,
): OpenClue[] {
  if (!isAutonomousCampaign(db, campaignId)) return [];
  const lineage = timelineLineage(db, campaignId);
  const found = (
    db
      .prepare(
        `SELECT value_text value FROM world_facts WHERE campaign_id=? AND subject_kind='campaign'
        AND visibility='public' AND superseded_at IS NULL AND (predicate LIKE '${CLUE}%' OR predicate LIKE '${LATE_CLUE}%')`,
      )
      .all(campaignId) as { value: string }[]
  ).map((row) => row.value);
  const isFound = (text: string) => found.some((value) => sameClue(value, text));
  const story = storyClues(db, campaignId).filter((clue) => !isFound(clue.text));
  const later = db.prepare(
    `SELECT count(*) n FROM adventure_turns turn WHERE turn.campaign_id=? AND turn.session_id=?
      AND turn.mode='original' AND turn.state='completed' AND turn.rowid>? AND ${visibleTurnSql("turn", "?")}`,
  );
  const attempts = db
    .prepare(
      `SELECT * FROM (SELECT turn.id turnId,turn.rowid position,json_extract(attempt.result_json,'$.result.missed') missed,
          json_extract(attempt.result_json,'$.result.summary') summary
        FROM turn_attempt_executions attempt JOIN adventure_turns turn ON turn.id=attempt.turn_id
        WHERE attempt.campaign_id=? AND attempt.session_id=? AND attempt.state='committed'
          AND json_extract(attempt.result_json,'$.result.missed') IS NOT NULL AND turn.state='completed'
          AND ${visibleTurnSql("turn", "?")} ORDER BY turn.rowid DESC LIMIT ${MISSED_LOOKBACK}) ORDER BY position`,
    )
    .all(campaignId, sessionId, lineage) as { turnId: string; position: number; missed: string; summary: string }[];
  const plain = ({ locationId: _place, ...clue }: StoryClue): OpenClue => clue;
  const missed: OpenClue[] = [];
  for (const row of attempts) {
    const entry = JSON.parse(row.missed) as MissedClue;
    const prepared = entry.storyClueId ? story.find((clue) => clue.clueId === entry.storyClueId) : undefined;
    // The Director may have revealed a prepared clue in the meantime.
    if ((entry.storyClueId && !prepared) || isFound(entry.text)) continue;
    if (missed.some((clue) => sameClue(clue.text, entry.text))) continue;
    missed.push({
      ...(prepared ? plain(prepared) : { clueId: `missed:${row.turnId}`, text: entry.text }),
      missed: {
        turnId: row.turnId,
        locationId: entry.locationId,
        whileTrying: row.summary,
        turnsAgo: (later.get(campaignId, sessionId, row.position, lineage) as { n: number }).n,
      },
    });
  }
  return [
    ...missed.slice(0, MAX_MISSED_CLUES),
    ...story
      .filter((clue) => !missed.some((entry) => entry.clueId === clue.clueId))
      .filter((clue) => clue.story.opens.length === 0 || (here !== null && clue.locationId === here))
      .slice(0, MAX_STORY_CLUES)
      .map(plain),
  ];
}

/** The clue a ruling is about: one that is waiting, or a new one the game master named. */
export function clueOf(asked: AttemptClue | null | undefined, open: readonly OpenClue[]): OpenClue | null {
  if (!asked) return null;
  const { clueId, text } = asked;
  const waiting = open.find((clue) => (clueId ? clue.clueId === clueId : text && sameClue(clue.text, text)));
  return waiting ?? (text ? { clueId: "new", text: clip(text) } : null);
}

/** The clue that has waited long enough to turn up by itself. */
export const overdueClue = (open: readonly OpenClue[]): OpenClue | null =>
  open.find((clue) => clue.missed && clue.missed.turnsAgo >= TURNS_BEFORE_CLUE_RETURNS) ?? null;
