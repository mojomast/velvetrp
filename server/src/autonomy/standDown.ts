/**
 * Won acts that take an opponent out of the fight without a killing blow. The story says that somebody gave up, ran or
 * was tied up, so the fight must know it too, even when the ruling forgot to end it.
 */
import type { AttemptRuling, WorldEffect } from "@velvet/contracts";
import * as read from "../repo/autopilotReadRepo.js";
import { conditionsFor } from "../repo/encounter/combatConditionRuntime.js";
import { getRepositoryDatabase } from "../repo/repoContext.js";

const WEAPONS = "(?:weapons?|arms|blades?|swords?|kni(?:fe|ves)|daggers?|clubs?|spears?|axes?|bows?)";
const GIVE_UP = new RegExp(
  `\\b(?:surrender|yield|give (?:it |yourself |yourselves )?up|(?:drop|lay down|put down|throw down) (?:your|his|her|their|the) (?:\\w+ )?${WEAPONS})\\b`,
  "iu",
);
const STOP_FIGHTING =
  /\b(?:truce|parley|stand down|back (?:down|off)|(?:stop|end|quit|cease|no more|no need for) (?:(?:this|the|our|your|all this) )?(?:fight(?:ing)?|madness|bloodshed|violence)|(?:beg|ask|tell|order|urge|convince|persuade|implore|plead with) (?:\S+ ){1,4}?to (?:stop|leave|go|run|flee|walk away|let (?:me|us) (?:go|pass|leave))|let (?:me|us) (?:go|pass|leave)|talk (?:\S+ ){1,3}?(?:down|out of))\b/iu;
const BINDING =
  /\b(?:tie|tying|bind|binding|pin|pinning|hogtie|shackle|handcuff|manacle|lash)\b(?! (?:my|our|the door|a bandage))/iu;
const TALKS = /^(?:persuasion|intimidation|deception)$/iu;
const HELD = ["prone", "restrained", "grappled"];

const ends = (reason: "surrender" | "parley" | "flee"): WorldEffect => ({ kind: "encounter.end", reason });

/** The effects of a won act in a fight, together with what they mean for the fight itself. */
export function standingDown(
  room: { campaignId: string; sessionId: string; declaration: string },
  ruling: AttemptRuling,
  effects: readonly WorldEffect[],
): WorldEffect[] {
  if (effects.some((effect) => effect.kind === "encounter.end")) return [...effects];
  const db = getRepositoryDatabase();
  const fight = read.activeEncounterOf(db, room.campaignId, room.sessionId);
  const foes = (fight?.combatants ?? []).flatMap((value) =>
    value.kind === "enemy" && value.team === "enemies" && value.status === "active"
      ? [{ ...value, npcId: read.npcBehindCombatant(db, room.campaignId, value.combatantId) }]
      : [],
  );
  if (!fight || !foes.length) return [...effects];
  const { stunt } = ruling;
  // Whoever is down, held or badly hurt already cannot keep somebody from tying them up for good.
  const caught =
    stunt?.does === "entangle" && BINDING.test(room.declaration)
      ? foes.find(
          (foe) =>
            foe.npcId &&
            foe.combatantId === stunt.target &&
            (foe.hitPoints * 2 <= foe.maximumHitPoints ||
              HELD.some((held) => conditionsFor(db, fight.encounterId, foe.combatantId, fight.round).has(held))),
        )
      : undefined;
  const all: WorldEffect[] = [
    ...effects,
    ...(caught
      ? [
          {
            kind: "entity.status" as const,
            entityKind: "npc" as const,
            entityId: caught.npcId!,
            status: "captured" as const,
          },
        ]
      : []),
  ];
  const how = (npcId: string | null) =>
    all.flatMap((effect): ("surrender" | "parley" | "flee")[] => {
      if (effect.kind === "entity.status" && effect.entityKind === "npc" && effect.entityId === npcId)
        return effect.status === "captured" ? ["surrender"] : effect.status === "fled" ? ["flee"] : [];
      if (effect.kind === "npc.move" && effect.npcId === npcId) return ["flee"];
      return effect.kind === "npc.join" && effect.npcId === npcId ? ["parley"] : [];
    })[0];
  const gone = foes.filter((foe) => foe.npcId && how(foe.npcId));
  if (gone.length === foes.length) return [ends(how(gone[0]!.npcId)!), ...all];
  if (gone.length) return [...gone.map((foe): WorldEffect => ({ kind: "fight.leave", npcId: foe.npcId! })), ...all];
  // Words won over the last opponent, with nothing else to show for it.
  const talks =
    TALKS.test(ruling.check?.skill?.trim() ?? "") && (!stunt || stunt.does === "frighten") && foes.length === 1;
  if (talks && GIVE_UP.test(room.declaration)) return [ends("surrender"), ...all];
  return talks && STOP_FIGHTING.test(room.declaration) ? [ends("parley"), ...all] : all;
}
