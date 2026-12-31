/**
 * One story of two heroes over a day and a night, played turn by turn through the real server with a scripted game
 * master. It has travel, rolls, a wound, an aim, a fight and a night's wait, which is all a replay can show.
 */
import type { WorldEffect } from "@velvet/contracts";
import { LongrunGame, call, execute, query, type RulingSpec, type SceneSnapshot } from "./longrunCampaign.js";

type Told = string | { won: string; lost: string };
interface Beat {
  /** The second hero acts; the first one otherwise. */
  second?: true;
  say: string;
  told: Told;
  roll?: [ability: "dexterity" | "charisma" | "wisdom" | "intelligence", skill: string, difficulty?: "easy" | "hard"];
  does?: (scene: SceneSnapshot) => WorldEffect[];
  fails?: (scene: SceneSnapshot) => WorldEffect[];
}

const minutes = (value: number): WorldEffect => ({ kind: "time.advance", minutes: value });
const go = (destination: string): WorldEffect => ({ kind: "party.travel", destination });
const clue = (scene: SceneSnapshot, predicate: string, value: string): WorldEffect => ({
  kind: "fact.set",
  subjectKind: "campaign",
  subjectId: scene.campaignId,
  predicate,
  value,
  visibility: "public",
  significance: "major",
});
const npcId = (name: string) =>
  query<{ id: string }>("SELECT npc_id id FROM campaign_npcs_v28 WHERE public_name=?", name)[0]!.id;
const FOE = "Rennick Voss";

export const REPLAY_BEATS: readonly Beat[] = [
  {
    say: 'I kneel at the grate and hold the back of my hand to the draught. "Warm," I say. "It should not be warm."',
    told: 'The air that comes up between the bars is as warm as breath, and it smells of struck flint. Behind you a carter stops his handcart. "It was cold yesterday," he says. "Cold as a cellar. I remember, because my knee was glad of it."\n\nHe looks at the grate, and then at you, and he does not walk on.',
    does: (scene) => [
      clue(scene, "clue-warm-draught", "The draught from the grate at Slake-Head turned warm overnight."),
      minutes(20),
    ],
  },
  {
    second: true,
    say: "I walk the queue at the grate and ask who went down last night, and who has not come home.",
    told: {
      won: 'Three names, given quietly. A woman with a rope burn across her palm adds the fourth, and holds on to your sleeve while she says it. "They went to look at the seals. Nobody told them to. That is the part you should ask about."',
      lost: "People look at the badge on your coat before they look at your face. You get two names and a great many shrugs.",
    },
    roll: ["charisma", "Persuasion", "easy"],
    does: (scene) => [
      clue(scene, "clue-four-missing", "Four of the crew went down to look at the seals and have not come home."),
      minutes(30),
    ],
    fails: () => [minutes(30)],
  },
  {
    say: "I say it aloud so that nobody can pretend they did not hear: I will find the four who went below, and bring them up.",
    told: 'Nobody cheers. An old carrier takes his cap off, turns it round once in his hands and puts it back on. It is the most solemn thing you have seen in this town.\n\n"Then you will want to begin at the Post," he says. "They signed out there. If they signed."',
    does: () => [
      {
        kind: "goal.set",
        title: "Bring up the four who went below",
        steps: ["Find out where they signed out", "Get past whoever keeps the seals", "Go down and find them"],
      },
    ],
  },
  {
    say: "I go to Gasward Post.",
    told: "The road drops between walls that lean toward each other like old friends. At Gasward Post the lamps are lit although it is morning, and every one of them burns a little blue.",
    does: () => [go("Gasward Post")],
  },
  {
    say: "I read the sign-out ledger upside down while I ask the clerk about the weather.",
    told: {
      won: 'Four names in four hands, and beside them a fifth hand that has written *returned* against each. The ink of that fifth hand is still brown. It has not had a night to turn black.\n\n"Fine weather," says the clerk. "For the time of year."',
      lost: "The clerk turns the ledger face down with one finger, without hurry, and goes on talking about the weather.",
    },
    roll: ["intelligence", "Investigation"],
    does: (scene) => [
      clue(
        scene,
        "clue-false-ledger",
        "Somebody wrote the four down as returned this morning, in ink that is still brown.",
      ),
      minutes(15),
    ],
    fails: () => [minutes(15)],
  },
  {
    second: true,
    say: 'I lean on the counter. "Friend, I carried two dead up those steps last winter. I am not carrying four. Who told you to write that?"',
    told: {
      won: 'The clerk\'s pen stops. He does not look up. "I write what I am handed," he says at last, very low. "It was handed to me with a coin on top of it. From the furnace yard."',
      lost: '"Then you know the steps," says the clerk, "and you know where the door is."',
    },
    roll: ["charisma", "Persuasion"],
    does: (scene) => [
      clue(scene, "clue-paid-clerk", "The clerk was paid from the furnace yard to write the four down as returned."),
      minutes(10),
    ],
    fails: () => [minutes(10)],
  },
  {
    say: "I reach through the lamp bracket to pull the seal tag loose and see whose mark is on it.",
    told: {
      won: "The tag comes away with a small dry click. The mark on it is a hand holding a key, and the wax is new.",
      lost: "The lamp spits. For a moment your sleeve is a very bright thing to be wearing, and then it is only your arm that hurts.",
    },
    roll: ["dexterity", "Sleight of Hand", "hard"],
    does: () => [{ kind: "item.gain", label: "a seal tag with a hand and a key", quantity: 1 }, minutes(5)],
    fails: () => [{ kind: "actor.harm", severity: "minor" }, minutes(5)],
  },
  {
    second: true,
    say: 'I sit Tessel down on the step, rinse the arm and wrap it. "You could ask me to do these things," I say. "I have worse sleeves."',
    told: "There is water, and a clean strip of linen, and for the length of time it takes to tie a knot nobody wants anything from either of you.\n\nA lamplighter's boy watches from the corner. When you look at him, he points down the hill, toward the noise.",
    does: () => [{ kind: "actor.heal", amount: "minor" }, minutes(20)],
  },
  {
    say: "I go to Slake-Head.",
    told: "You come back up to Slake-Head, and the queue at the grate is longer than it was. Somebody has set out a table, and somebody else has set a kettle on it, and that is how you can tell it has become serious.",
    does: () => [go("Slake-Head")],
  },
  {
    second: true,
    say: "I go to Rolling Furnace.",
    told: "You come down to Rolling Furnace. You hear the furnace yard before you see it, and then you see it before you believe it: the great mouth stands open and cold, and in front of it people wait behind a rope as if it might begin again out of politeness.",
    does: () => [go("Rolling Furnace")],
  },
  {
    say: "I follow the warm pipe with my palm, all the way to Rolling Furnace.",
    told: "The pipe runs warm under your hand for the whole length of the street, and stops being warm three steps from the furnace wall. Whatever heat this town still has is going somewhere else.",
    does: (scene) => [
      go("Rolling Furnace"),
      clue(scene, "clue-warm-pipe", "The heat leaves the pipe three steps before the furnace wall."),
    ],
  },
  {
    say: '"Master Voss," I say, and hold the ledger page where the crowd can read it. "Is this your hand, or only your coin?"',
    told: {
      won: 'Rennick Voss reads the page through once, and a second time, and by then the crowd has read it too. The rope is not doing much any more.\n\n"You are very thorough," he says. It is not a compliment, and the hand he puts in his coat is not looking for spectacles.',
      lost: 'Rennick Voss does not look at the page. He looks at the crowd, and smiles for them. "The surveyor is tired," he tells it. "We are all tired."',
    },
    roll: ["charisma", "Intimidation"],
    does: () => [{ kind: "npc.move", npcId: npcId(FOE), locationId: "here" }, minutes(10)],
    fails: () => [{ kind: "npc.move", npcId: npcId(FOE), locationId: "here" }, minutes(10)],
  },
  {
    say: "I attack Rennick Voss before the hand comes out of the coat.",
    told: "The rope goes down and the crowd goes back, and there is a space in front of the cold furnace with three people in it.",
    does: () => [{ kind: "encounter.start", npcId: npcId(FOE), struckFirst: true }],
  },
];
/** Said again until the fight is over. */
export const FIGHT_WORDS = "I press the attack on Rennick Voss and keep my back to the wall.";
export const AFTER_THE_FIGHT: readonly Beat[] = [
  {
    second: true,
    say: "I put my coat over his face, and then I ask the crowd for the keys, because somebody here has always known who holds them.",
    told: 'It takes a while. Then a girl of perhaps nine walks out from behind the rope, holds up a ring with three keys on it and says, quite distinctly, "He made me carry them because nobody looks at me."\n\n"I am looking at you," you say, and she gives them to you.',
    does: () => [{ kind: "item.gain", label: "ring with three keys", quantity: 1 }, minutes(40)],
  },
  {
    say: "I wait until nightfall.",
    told: "The yard empties by twos and threes. The lamps come on along the bench, blue at the heart, and above the roofs the first stars show in a sky that nobody has smoked up today.",
    does: () => [minutes(480)],
  },
  {
    second: true,
    say: "I try the keys on the iron door behind the furnace, one after the other, as quietly as I can.",
    told: {
      won: "The third key turns as if it had been waiting for you. Behind the door there are steps, and from the bottom of the steps, very faintly, comes the sound of somebody knocking on a pipe. Three, and a rest. Three, and a rest.",
      lost: "The second key sticks. When it comes loose it does so with a shriek that every dog on the bench answers.",
    },
    roll: ["dexterity", "Sleight of Hand", "easy"],
    does: (scene) => [
      clue(scene, "clue-knocking", "Somebody is knocking on a pipe at the bottom of the steps behind the furnace."),
      minutes(15),
    ],
    fails: (scene) => [
      clue(scene, "clue-knocking", "Somebody is knocking on a pipe at the bottom of the steps behind the furnace."),
      minutes(30),
    ],
  },
  {
    say: "I go to Cold Kiln.",
    told: 'The steps come out at Cold Kiln, which has not been lit in your lifetime. Four people are sitting in it round a lantern, and one of them still has the wrench in his hand.\n\n"You took your time," he says, and then his face does something complicated, and he puts the wrench down.',
    does: () => [go("Cold Kiln")],
  },
  {
    second: true,
    say: "I count them. Then I count them again, because I want to.",
    told: 'One, two, three, four. One, two, three, four.\n\n"All here," says the youngest. "We only did not know whether there was still a here to come back to."',
    does: (scene) => [
      clue(scene, "clue-four-found", "The four who went below are alive, in the old kiln."),
      minutes(20),
    ],
  },
  {
    say: "I wait until morning, and sit where I can see the door.",
    told: "Nobody comes. Toward the end of the night the light in the kiln's throat goes from black to grey, and from grey to the colour of the inside of a shell.",
    does: () => [minutes(420)],
  },
  {
    say: "I go to Slake-Head.",
    told: "At Slake-Head there are more people round the grate than there were yesterday. They have kept the kettle going all night. When the first of the four comes up the road, the old carrier takes off his cap, and this time he does not put it back on.",
    does: () => [go("Slake-Head")],
  },
];

/** Plays the whole story and leaves the game standing at its last turn. */
export async function playReplayStory(game: LongrunGame): Promise<{ first: string; second: string }> {
  const { campaignId } = game;
  const first = game.actorId;
  const second = query<{ id: string }>(
    "SELECT id FROM campaign_actors WHERE campaign_id=? AND id<>?",
    campaignId,
    first,
  )[0]!.id;
  const here = () =>
    query<{ id: string }>("SELECT location_id id FROM campaign_actor_locations_v28 WHERE actor_id=?", game.actorId)[0]!
      .id;
  let telling: Told = "";
  let holding = false;
  const inner = game as unknown as { respond: (input: { tools?: { name: string }[]; messages: unknown }) => unknown };
  const respond = inner.respond.bind(game);
  inner.respond = (input) => {
    const names = (input.tools ?? []).map((tool) => tool.name);
    if (holding && names.includes("combat_action.execute")) {
      const tool = input.tools!.find(({ name }) => name === "combat_action.execute") as unknown as {
        parameters: { oneOf?: { properties: Record<string, { const: string }> }[] };
      };
      const guard = tool.parameters.oneOf?.find(({ properties }) => /dodge/u.test(properties.legalActionId!.const));
      if (guard)
        return call("combat_action.execute", {
          legalActionId: guard.properties.legalActionId!.const,
          legalActionDigest: guard.properties.legalActionDigest!.const,
        });
    }
    if (!names.includes("submit_adventure_narration") || names.includes("submit_attempt_ruling")) return respond(input);
    const lost = /outcome\W+failure/u.test(JSON.stringify(input.messages));
    return call("submit_adventure_narration", {
      narration: typeof telling === "string" ? telling : lost ? telling.lost : telling.won,
    });
  };
  const play = async (beat: Beat) => {
    game.actorId = beat.second ? second : first;
    telling = beat.told;
    const place = here();
    const settle = (list: Beat["does"]) => (scene: SceneSnapshot) =>
      (list?.(scene) ?? []).map((effect) =>
        effect.kind === "npc.move" && effect.locationId === "here" ? { ...effect, locationId: place } : effect,
      );
    const ruling: RulingSpec = {
      kind: beat.roll ? "check" : "automatic",
      summary: "You try it",
      ...(beat.roll
        ? {
            check: { ability: beat.roll[0], skill: beat.roll[1], difficulty: beat.roll[2] ?? "medium", mode: "normal" },
          }
        : {}),
      onSuccess: settle(beat.does),
      onFailure: settle(beat.fails),
    };
    return game.play(beat.say, { tag: "replay", ruling });
  };
  for (const hero of [first, second])
    execute("UPDATE rpg_actor_resources SET current=34,max=34 WHERE actor_id=? AND name='health'", hero);
  for (const beat of REPLAY_BEATS) await play(beat);
  const fighting = () => query("SELECT 1 FROM encounter WHERE status='active'").length > 0;
  for (let round = 0; round < 30 && fighting(); round += 1) {
    game.actorId = first;
    // The first rounds are spent behind a raised arm, so that there is a fight to look at.
    holding = round < 2;
    telling = "Steel rings on the furnace wall, and the crowd draws one breath together.";
    await game.play(holding ? "I dodge, and keep my back to the wall." : FIGHT_WORDS, { tag: "fight" });
  }
  for (const beat of AFTER_THE_FIGHT) await play(beat);
  game.actorId = first;
  return { first, second };
}
