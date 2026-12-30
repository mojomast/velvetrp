/** The showcase scenario: who sits at the table, and what each player is after at each point. No outcome is written. */
export type SeatKey = "orra" | "tessel" | "wren" | "brannoch";

export const SEATS: readonly { key: SeatKey; name: string; about: string }[] = [
  {
    key: "orra",
    name: "Orra Staple",
    about:
      "a hill-dwarf cleric and rescue forewoman. Warm, plain, names before titles. Nobody is expendable, not even an enemy. Asks who is still below.",
  },
  {
    key: "tessel",
    name: "Tessel Venn",
    about:
      "a high-elf wizard and heat surveyor turned whistleblower. Exact, dry, understated. Would rather prove a thing than win a fight. Never guesses.",
  },
  {
    key: "wren",
    name: "Wren Tallow",
    about:
      "a halfling thief in a clerk's coat. Fast, funny, always selling something. Wants the Frit Concord's ledger, because her brother Pim's name was struck off its payroll.",
  },
  {
    key: "brannoch",
    name: "Brannoch Oake",
    about:
      "a huge, quiet half-orc who fed the Rolling Furnace for eleven years. Few words. Swore off killing. Wants the furnace to belong to the people who feed it.",
  },
];

export interface Beat {
  who: SeatKey;
  intent: string;
  /** Used only when no model writes the line. */
  line: string;
  /** Where this beat takes the hero, and who comes along. */
  to?: string;
  with?: SeatKey[];
}

export const BEATS: readonly Beat[] = [
  {
    who: "orra",
    intent:
      "Injured workers are being carried up. Kneel by the worst hurt one, treat them, and ask by name who is still below and what they saw before the ground moved.",
    line: "I kneel by the worst hurt worker and bind the burns. 'What's your name? Who is still below?'",
  },
  {
    who: "tessel",
    intent:
      "Hold yesterday's official vent reading against the raw log and show, in front of everybody, that somebody changed the numbers. Ask whose hand wrote the correction.",
    line: "I hold the raw log against the official reading and show the crowd where the numbers were changed.",
  },
  {
    who: "wren",
    intent:
      "While everybody stares at Tessel's numbers, steal something that opens doors in the Concord's world from somebody official here: a pass, a seal or a ring of keys.",
    line: "While they stare at the numbers I lift the pass from the nearest official's belt.",
  },
  {
    who: "brannoch",
    intent:
      "Declare a goal of your own that no quest asked for: by tomorrow the Rolling Furnace will belong to the crews who feed it. Say it aloud to the workers and ask who will stand with you.",
    line: "I say it so the whole street hears. 'By tomorrow the Rolling Furnace belongs to the crews. Who stands with me?'",
  },
  {
    who: "wren",
    intent: "Lead the way to the Rolling Furnace, where the damper was moved. Say 'I go to Rolling Furnace' and why.",
    line: "I go to Rolling Furnace, whistling, with somebody else's keys in my pocket.",
    to: "Rolling Furnace",
    with: ["tessel", "orra", "brannoch"],
  },
  {
    who: "wren",
    intent:
      "Rennick Voss, the Concord's soft-spoken enforcer, is here. Lie to him magnificently: you are the auditor from the Saltmarch buyers, you are early, and you will see the damper log now.",
    line: "'Mister Voss? Saltmarch audit. I'm early. The damper log, please, and a chair.'",
  },
  {
    who: "tessel",
    intent:
      "While Voss is busy with Wren, examine the damper wheel itself: chalk, scratches, soot lines, heat. Work out when it was turned and by whom, and say what it proves.",
    line: "I dust the damper wheel with chalk and read the soot line to see when it was last turned.",
  },
  {
    who: "brannoch",
    intent:
      "Step between Rennick Voss and the only door, close it, and tell him quietly what you think he did to the people in the lower gallery. Demand that he admits it.",
    line: "I close the door and stand in front of it. 'You turned that wheel, Voss. There were people below.'",
  },
  {
    who: "wren",
    intent:
      "Voss is about to slip away with the proof. Start the fight with a dirty trick aimed at Rennick Voss: fling hot ash from the slag pan in his face, or yank the chain he stands on.",
    line: "I fling a scoop of hot ash straight into Rennick Voss's face.",
  },
  {
    who: "orra",
    intent:
      "The fight is over. Stop anybody from finishing Rennick Voss. Bind his hands with your rope, see to his wounds, and tell him he will live to be asked questions.",
    line: "I bind Rennick Voss's hands with my rope and see to his wounds. 'You'll live. Then you'll talk.'",
  },
  {
    who: "tessel",
    intent:
      "Question the captive Rennick Voss coldly and precisely: who ordered the damper moved, and where is it written down? Use the evidence from the wheel against him.",
    line: "'The soot says the fourth bell. Who gave the order, Voss, and where is it written?'",
  },
  {
    who: "brannoch",
    intent:
      "Take the captive Rennick Voss along with you to The Steps, where the crews live, so that they can look him in the eye. Haul him up, say 'I take Voss along to The Steps'.",
    line: "I haul Voss to his feet and take him along to The Steps.",
    to: "The Steps",
    with: ["orra"],
  },
  {
    who: "wren",
    intent:
      "The party splits. You and Tessel go to Concord Hall, where the ledger is kept, but not by daylight: say that you go to Concord Hall and wait nearby until nightfall.",
    line: "I go to Concord Hall and find a doorway to wait in until nightfall.",
    to: "Concord Hall",
    with: ["tessel"],
  },
  {
    who: "wren",
    intent: "Wait in the shadows by Concord Hall until midnight, counting the lamps that go out.",
    line: "I wait until midnight, counting the lamps as they go out.",
  },
  {
    who: "wren",
    intent:
      "It is dark. Use the stolen pass or your tools to slip into Concord Hall past whoever keeps watch, and find Guildmaster Sera Fenn's private ledger.",
    line: "I slip into the dark hall past the watch and pick the lock of Sera Fenn's office to find her ledger.",
  },
  {
    who: "tessel",
    intent:
      "Cover for Wren with a clever use of magic and physics, no violence: a cold draught, frost on a hinge, a light where there should be none, to draw the night watch away.",
    line: "I frost the far door's hinges until they crack like a shot, to draw the watch away from Wren.",
  },
  {
    who: "wren",
    intent:
      "Read the ledger by a stolen candle. Look for the payment to Voss, and for your brother Pim's name. Take the ledger with you, and leave a cheeky receipt in its place.",
    line: "I read the ledger by candle for Voss's payment and Pim's name, take it, and leave a receipt in its place.",
  },
  {
    who: "orra",
    intent:
      "Meanwhile at The Steps, with the captive Voss in front of the crews: ask the captive to testify, and in return promise him that you will let him go free afterwards. Mean it.",
    line: "'Testify, Voss, and I'll cut that rope myself. You have my word, and these people heard it.'",
  },
  {
    who: "brannoch",
    intent:
      "Speak to the crews at The Steps, Dolph Marrow and Orl Tace among them if they are here. Ask them to down tools at dawn and walk with you to take the Rolling Furnace peacefully.",
    line: "'At dawn we down tools and walk to the furnace together. No blood. Are you with me?'",
  },
  {
    who: "orra",
    intent:
      "Keep your word: cut Rennick Voss's ropes and let him go, whatever the others say. Tell him what you hope he does with it.",
    line: "I cut Voss's ropes and let him go. 'I gave my word. Do something decent with it.'",
  },
  {
    who: "tessel",
    intent: "Go to Slake-Head with the proof, where everybody will gather at first light. Say 'I go to Slake-Head'.",
    line: "I go to Slake-Head with the ledger's figures copied in my own hand.",
    to: "Slake-Head",
    with: ["wren", "orra", "brannoch"],
  },
  {
    who: "tessel",
    intent:
      "At Slake-Head, ring the great alarm bell, then read the ledger's figures beside your own measurements to the whole street, plainly, so that nobody can say they did not know.",
    line: "I ring the bell and read the ledger beside my own figures to the whole street.",
  },
  {
    who: "brannoch",
    intent:
      "Call on the crowd to walk to the Rolling Furnace now and take it over, together and unarmed. This is your goal: finish it.",
    line: "'Now. Together. Nobody carries a weapon.' I start walking and hold out my hand to the first of them.",
  },
  {
    who: "wren",
    intent:
      "A quiet last moment. Find somebody this night has changed, thank or needle them, and say what you will do about your brother Pim's name.",
    line: "I find a quiet step, open the ledger at Pim's name, and ask who remembers him.",
  },
];

/** What each player tends to try in a fight, in turn. */
export const FIGHT_BRIEFS: Record<SeatKey, readonly { intent: string; line: string }[]> = {
  orra: [
    {
      intent:
        "Protect the most hurt friend, or if nobody is hurt, hook an opponent's legs with your hammer to put them on the ground. Name the opponent.",
      line: "I hook my hammer behind the nearest opponent's knee to put them on the ground.",
    },
    {
      intent: "Call on the enemies to give up, and give them an honest reason to.",
      line: "'Enough! Put it down and everybody walks home.'",
    },
    {
      intent: "Strike the opponent who is closest to falling with your warhammer, to knock them out and not to kill.",
      line: "I strike with my warhammer to knock them out, not to kill.",
    },
  ],
  tessel: [
    {
      intent:
        "Use the furnace itself against one named opponent: frost under their boots, a jet of steam, a swinging hoist.",
      line: "I loose a jet of steam across the opponent's eyes.",
    },
    {
      intent: "Attack an opponent with your quarterstaff or freeze the floor under them so that they fall.",
      line: "I freeze the floor under the opponent's boots.",
    },
  ],
  wren: [
    {
      intent: "Slip in low and cut a purse, a strap or a belt, or knock the weapon out of one named opponent's hand.",
      line: "I dart in and knock the weapon from the opponent's hand.",
    },
    {
      intent: "Use the opening: strike a distracted opponent with your shortsword, without killing.",
      line: "I strike the distracted opponent with the flat of my shortsword.",
    },
    {
      intent: "Tangle one named opponent in a hoist chain or a stoker's apron.",
      line: "I tangle the opponent in the hoist chain.",
    },
  ],
  brannoch: [
    {
      intent: "Shove one named opponent bodily back, over a barrow or into a heap of clinker, with your bare hands.",
      line: "I shove the opponent back into the clinker heap.",
    },
    {
      intent: "Hit the opponent with your greatclub to knock them out cold. You do not kill.",
      line: "I hit the opponent with my greatclub to knock them out cold.",
    },
  ],
};
