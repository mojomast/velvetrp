/**
 * Server-owned enemy temperament, target choice and morale. Every input is durable combat state and
 * the pinned enemy template; no caller or model value participates.
 */
import type DatabaseDriver from "better-sqlite3";
import type { MonsterAttackStep } from "../../rulesets/dnd5e/monsters.js";
import { combatantArmorClass } from "./combatantArmorClass.js";

export type EnemyTemperament = "beast" | "mindless" | "undead" | "cunning" | "leader" | "brute";

const slugs = (value: string) => new Set(value.split(/\s+/u).filter(Boolean));

// The pinned catalog records neither creature type nor Intelligence, so temperament is classified here
// by the SRD slug of the pinned template. Anything unlisted (dragons, fiends, giants...) is a brute.
const TEMPERAMENTS: ReadonlyArray<readonly [EnemyTemperament, ReadonlySet<string>]> = [
  [
    "beast",
    slugs(`bat cat crab giant-fire-beetle jackal lizard rat weasel blood-hawk giant-rat giant-weasel mastiff
      axe-beak boar constrictor-snake giant-bat giant-lizard giant-wolf-spider panther wolf ape black-bear crocodile
      giant-goat warhorse worg brown-bear death-dog dire-wolf giant-eagle giant-hyena giant-octopus giant-spider
      giant-toad giant-vulture hippogriff lion swarm-of-quippers tiger ankheg giant-boar giant-constrictor-snake
      giant-elk grick griffon hunter-shark plesiosaurus polar-bear rhinoceros saber-toothed-tiger
      swarm-of-poisonous-snakes basilisk giant-scorpion killer-whale owlbear winter-wolf elephant bulette
      giant-crocodile giant-shark triceratops mammoth giant-ape tyrannosaurus-rex roc purple-worm remorhaz`),
  ],
  [
    "mindless",
    slugs(`training-dummy skeleton zombie ogre-zombie minotaur-skeleton animated-armor rug-of-smothering
      shield-guardian flesh-golem clay-golem stone-golem iron-golem gelatinous-cube ochre-jelly black-pudding`),
  ],
  ["undead", slugs(`ghoul ghast specter ghost wight wraith mummy mummy-lord vampire vampire-spawn lich will-o-wisp`)],
  [
    "cunning",
    slugs(`goblin kobold bandit hobgoblin scout spy assassin cultist guard tribal-warrior priest druid mage archmage
      duergar wererat doppelganger imp quasit`),
  ],
  ["leader", slugs(`bandit-captain knight gladiator veteran half-red-dragon-veteran cult-fanatic`)],
];

/** Stat blocks that are people, whom a blow by hand can knock out. The catalog does not record it either. */
const HUMANOIDS = slugs(`acolyte archmage assassin bandit bandit-captain berserker commoner cult-fanatic cultist druid
  gladiator guard knight mage noble priest scout spy thug tribal-warrior veteran half-red-dragon-veteran bugbear
  deep-gnome-svirfneblin drow duergar gnoll goblin hobgoblin kobold lizardfolk merfolk orc sahuagin wereboar wererat
  werebear weretiger werewolf`);
export const isHumanoid = (definitionId: string): boolean =>
  HUMANOIDS.has(definitionId.slice(definitionId.lastIndexOf(":") + 1));

export function enemyTemperament(definitionId: string): EnemyTemperament {
  const slug = definitionId.slice(definitionId.lastIndexOf(":") + 1);
  return TEMPERAMENTS.find(([, members]) => members.has(slug))?.[0] ?? "brute";
}

/** Autonomy is read from the database; a campaign without a stored setting is assisted. */
export function isAutonomousCampaign(db: DatabaseDriver.Database, campaignId: string): boolean {
  const row = db.prepare("SELECT level FROM campaign_autonomy WHERE campaign_id=?").get(campaignId) as
    { level: string } | undefined;
  return row !== undefined && row.level !== "assisted";
}

/** Token positions on the combat map bound to this encounter; empty without one. */
function tokenPositions(db: DatabaseDriver.Database, encounterId: string): Map<string, { x: number; y: number }> {
  const rows = db
    .prepare(
      `SELECT token.combatant_id id,token.x,token.y FROM tactical_maps_v58 map
      JOIN tactical_map_tokens_v58 token ON token.map_id=map.map_id
      WHERE map.encounter_id=? AND map.mode='combat' AND map.active=1 AND token.combatant_id IS NOT NULL`,
    )
    .all(encounterId) as Array<{ id: string; x: number; y: number }>;
  return new Map(rows.map((row) => [row.id, { x: row.x, y: row.y }]));
}

/** Damage each actor has dealt this fight, and when each last hit or swung at each combatant. */
function attackHistory(db: DatabaseDriver.Database, encounterId: string, targetId: string) {
  const rows = db
    .prepare(
      `SELECT command.actor_id actorId,command.resulting_revision revision,receipt.canonical_result_json json
      FROM combat_commands_v27 command JOIN combat_receipts_v27 receipt
        ON receipt.encounter_id=command.encounter_id AND receipt.command_id=command.command_id
      WHERE command.encounter_id=? AND command.actor_id IS NOT NULL ORDER BY command.resulting_revision`,
    )
    .all(encounterId) as Array<{ actorId: string; revision: number; json: string }>;
  const dealt = new Map<string, number>(),
    lastAttack = new Map<string, number>();
  type Outcome = { kind: string; targetId?: string; applied?: number };
  for (const row of rows) {
    const value = JSON.parse(row.json) as { resolution?: { outcomes?: Outcome[] }; outcomes?: Outcome[] };
    for (const outcome of value.resolution?.outcomes ?? value.outcomes ?? []) {
      if (outcome.kind !== "damage") continue;
      dealt.set(row.actorId, (dealt.get(row.actorId) ?? 0) + (outcome.applied ?? 0));
      if (outcome.targetId === targetId) lastAttack.set(row.actorId, row.revision);
    }
  }
  return { dealt, lastAttack };
}

/** Exact chance that the attack sequence brings a target from `hitPoints` to zero, ignoring criticals. */
export function fallChance(sequence: readonly MonsterAttackStep[], armorClass: number, hitPoints: number): number {
  let totals = new Map<number, number>([[0, 1]]);
  const add = (into: Map<number, number>, damage: number, chance: number) =>
    into.set(damage, (into.get(damage) ?? 0) + chance);
  for (const step of sequence) {
    const hit = Math.min(19, Math.max(1, 21 - (armorClass - step.attackBonus))) / 20;
    let dice = new Map<number, number>([[0, 1]]);
    for (let die = 0; die < step.damageDie.count; die += 1) {
      const next = new Map<number, number>();
      for (const [sum, chance] of dice)
        for (let face = 1; face <= step.damageDie.sides; face += 1)
          add(next, sum + face, chance / step.damageDie.sides);
      dice = next;
    }
    const next = new Map<number, number>();
    for (const [total, chance] of totals) {
      add(next, total, chance * (1 - hit));
      for (const [sum, share] of dice)
        add(next, Math.min(hitPoints, total + Math.max(0, sum + step.damageModifier)), chance * hit * share);
    }
    totals = next;
  }
  return totals.get(hitPoints) ?? 0;
}

function armorClassOf(db: DatabaseDriver.Database, encounterId: string, target: any, at: string): number {
  try {
    return combatantArmorClass(db, encounterId, target.campaign_id, target, at);
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/** Orders legal targets by the attacker's temperament, best first. Ties fall back to combatant id. */
export function rankTargets(
  db: DatabaseDriver.Database,
  encounterId: string,
  current: any,
  temperament: EnemyTemperament,
  sequence: readonly MonsterAttackStep[],
  targets: readonly any[],
): any[] {
  if (targets.length < 2) return [...targets];
  const { dealt, lastAttack } = attackHistory(db, encounterId, current.combatant_id);
  const score = new Map<string, readonly number[]>();
  if (temperament === "cunning") {
    const at = new Date().toISOString();
    for (const target of targets) {
      const armorClass = armorClassOf(db, encounterId, target, at);
      score.set(target.combatant_id, [-fallChance(sequence, armorClass, target.hit_points), armorClass]);
    }
  } else if (temperament === "leader" || temperament === "brute") {
    for (const target of targets) score.set(target.combatant_id, [-(dealt.get(target.actor_id) ?? 0)]);
  } else {
    const positions = tokenPositions(db, encounterId),
      self = positions.get(current.combatant_id);
    for (const target of targets) {
      const other = positions.get(target.combatant_id);
      const distance =
        self && other ? Math.max(Math.abs(self.x - other.x), Math.abs(self.y - other.y)) : Number.MAX_SAFE_INTEGER;
      score.set(target.combatant_id, [distance, -(lastAttack.get(target.actor_id) ?? 0)]);
    }
  }
  return [...targets].sort((left, right) => {
    const a = score.get(left.combatant_id)!,
      b = score.get(right.combatant_id)!;
    for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return a[index]! - b[index]!;
    return left.combatant_id < right.combatant_id ? -1 : 1;
  });
}

/** A combat map that leaves the token no open neighbouring square offers no way out. */
function cornered(db: DatabaseDriver.Database, encounterId: string, combatantId: string): boolean {
  const positions = tokenPositions(db, encounterId),
    self = positions.get(combatantId);
  if (!self) return false;
  const row = db
    .prepare("SELECT tiles_json FROM tactical_maps_v58 WHERE encounter_id=? AND mode='combat' AND active=1")
    .get(encounterId) as { tiles_json: string };
  const open = new Set(
    (JSON.parse(row.tiles_json) as Array<{ position: { x: number; y: number }; blocksMovement: boolean }>)
      .filter((tile) => !tile.blocksMovement)
      .map((tile) => `${tile.position.x},${tile.position.y}`),
  );
  for (const position of positions.values()) open.delete(`${position.x},${position.y}`);
  for (let dx = -1; dx <= 1; dx += 1)
    for (let dy = -1; dy <= 1; dy += 1) if (open.has(`${self.x + dx},${self.y + dy}`)) return false;
  return true;
}

export const moraleKey = (combatantId: string): string => `enemy-morale:${combatantId}`;

/**
 * Whether this enemy now owes its one morale check, and what failing it means. A check is due at a
 * quarter of maximum hit points when its side is outnumbered or has lost its leader.
 */
export function moraleDue(
  db: DatabaseDriver.Database,
  encounterId: string,
  current: any,
  temperament: EnemyTemperament,
): "flee" | "surrender" | null {
  if (temperament === "mindless" || current.hit_points * 4 > current.maximum_hit_points) return null;
  if (
    db
      .prepare("SELECT 1 FROM world_effect_commands WHERE campaign_id=? AND idempotency_key=?")
      .get(current.campaign_id, moraleKey(current.combatant_id))
  )
    return null;
  const others = db
    .prepare(
      `SELECT participant.combatant_id id,participant.team,participant.status,provenance.definition_id definitionId
      FROM combatant participant
      LEFT JOIN encounter_enemy_provenance_v31 provenance ON provenance.combatant_id=participant.combatant_id
      WHERE participant.encounter_id=?`,
    )
    .all(encounterId) as Array<{ id: string; team: string; status: string; definitionId: string | null }>;
  const side = others.filter((value) => value.team === current.team),
    standing = side.filter((value) => value.status === "active").length,
    opposing = others.filter((value) => value.team !== current.team && value.status === "active").length;
  const leaderFallen = side.some(
    (value) =>
      value.id !== current.combatant_id &&
      value.status !== "active" &&
      value.definitionId !== null &&
      enemyTemperament(value.definitionId) === "leader",
  );
  if (standing >= opposing && !leaderFallen) return null;
  if (temperament === "beast") return cornered(db, encounterId, current.combatant_id) ? null : "flee";
  return standing > 1 ? "flee" : "surrender";
}
