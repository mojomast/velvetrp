import { useState } from "react";
import { HOW_TO_PLAY } from "./start/firstMoves";

/**
 * The player's guide, a few short lines a topic: how to do things on this screen, in plain words. The tags hold the
 * words an experienced player may search with (HP, initiative, DC and the like); they are never shown.
 */
const topics: readonly { title: string; tags: string; lines: readonly string[] }[] = [
  {
    title: "Start here",
    tags: "beginner first play new how welcome ideas start",
    lines: [
      ...HOW_TO_PLAY,
      "Not sure what to do? Press one of the ideas near the box where you write.",
      "It puts the words in the box for you to change. Nothing goes until you press Send.",
    ],
  },
  {
    title: "Writing your turn",
    tags: "declaration action composer send chat message draft",
    lines: [
      "Write what your hero tries in the box that asks What do you do?",
      "Say it like you would to a friend: “I climb the wall and look over.”",
      "Press Send, or Ctrl and Enter, when you are happy with it.",
      "The story answers with what happens next.",
      "If you play more than one hero, choose who acts beside Playing as.",
      "Your words wait for you if you open something else.",
    ],
  },
  {
    title: "Adding people and things to your words",
    tags: "pieces references mention @ slash sheet context attach",
    lines: [
      "Press a person, a thing or a spell on the screen, then choose what to do with it.",
      "The start of a sentence appears in your box, ready for you to finish.",
      "Or press + beside the box to pick from a list.",
      "While you write, type @ for people and places, or / for what your hero has.",
      "Backspace takes a piece out, just like a letter.",
    ],
  },
  {
    title: "Your hero’s sheet",
    tags: "character sheet stats abilities skills hp health spells features",
    lines: [
      "Character opens your hero’s sheet beside the story. C opens it too.",
      "Search it, or jump to a part of it.",
      "Press a line on the sheet to add it to your words. Press it again to take it out.",
      "Looking at the sheet never uses anything up.",
    ],
  },
  {
    title: "Belongings",
    tags: "inventory equipment items gear wallet money coins shop trade give drop use",
    lines: [
      "Tools, then Belongings, shows what your hero carries and their money.",
      "From there you can use, give or drop a thing, and buy from a merchant who is here.",
      "You always see what will happen before you confirm it.",
    ],
  },
  {
    title: "The journal",
    tags: "field journal quests objectives aims npc cast people location handouts",
    lines: [
      "Journal shows what is going on.",
      "Where you are, who is here, your aims, and what your hero has left to use.",
      "It also keeps any handouts the story has given you.",
    ],
  },
  {
    title: "The map",
    tags: "tactical grid token marker square move path zoom pan keyboard",
    lines: [
      "Map shows the place around you. Your hero is your marker.",
      "Press an empty square to see the way there, then press Confirm move.",
      "Changed your mind? Press Don’t move.",
      "Drag to look around the map. It does not move anyone.",
      "Press someone else’s marker to see who they are.",
      "With the keyboard: arrow keys move, Enter picks a square, + and − zoom.",
    ],
  },
  {
    title: "Travelling to another place",
    tags: "world travel routes journey destination road",
    lines: [
      "The map lists the places your hero knows how to reach.",
      "Travel to a place puts the words in your box. Send them to set off.",
      "Something may stop you on the road. The story says where.",
      "To go on, write “Continue journey”, or the name of the place again.",
    ],
  },
  {
    title: "Rolling dice",
    tags: "dice roll d20 advantage disadvantage dc",
    lines: [
      "The game rolls for you whenever the story needs it.",
      "Each turn’s Details show what was rolled and what it needed.",
      "Dice lets you roll for fun, like 1d20 or 2d6+3. It changes nothing in the story.",
    ],
  },
  {
    title: "Fights",
    tags: "combat battle initiative quickness turn attack enemy round death save",
    lines: [
      "When a fight starts, a bar above the story shows the round and whose turn it is.",
      "Heroes with more Quickness go first.",
      "On your turn, write what you do, or pick a move from the bar.",
      "End turn lets the next one go.",
      "If your hero falls, press Fight to stay alive on your turn.",
      "Open combat shows the whole fight.",
    ],
  },
  {
    title: "Rewards",
    tags: "loot treasure reward claim gold xp",
    lines: [
      "When a fight is won, rewards wait in Combat & rewards.",
      "Choose the hero who takes each one, then confirm.",
    ],
  },
  {
    title: "Resting",
    tags: "rest short long heal health recover camp",
    lines: [
      "To rest, write it: “We stop to rest for an hour.”",
      "Or open Belongings and choose to rest.",
      "Resting brings back health and things your hero used up.",
      "You cannot rest in the middle of a fight.",
    ],
  },
  {
    title: "Going up a level",
    tags: "level up advancement xp experience progression",
    lines: [
      "When your hero can grow, open Tools, then Advancement.",
      "Choose the hero, make the choices it asks for, and look over the result.",
      "Nothing changes until you confirm.",
    ],
  },
  {
    title: "Inviting a friend",
    tags: "together multiplayer invite link friend party share",
    lines: [
      "Whoever runs the game can open Tools and press Invite a player.",
      "Copy the link and send it to your friend in a message.",
      "The link works once, for one week.",
      "Don’t open it yourself: this browser would join as the new player.",
    ],
  },
  {
    title: "Joining with a link",
    tags: "together multiplayer join seat choose hero new player",
    lines: [
      "Open the link your friend sent you.",
      "Choose a hero nobody plays yet, or make your own.",
      "If a fight is going on, you can join as soon as it ends.",
    ],
  },
  {
    title: "Playing together",
    tags: "together multiplayer writing typing alerts notice turn party split",
    lines: [
      "When a friend writes, you see “Mira is writing…”.",
      "When it is your turn in a fight, a short notice says so.",
      "On another tab, the page’s title counts what you missed. There is no sound.",
      "If the party splits up, the story marks turns that happen somewhere else.",
    ],
  },
  {
    title: "Who tells the story",
    tags: "dm gm game master director ai human narrator",
    lines: [
      "The game master tells the story. It can be a person, or the game itself.",
      "Tools, then Director, shows which.",
      "A person may look over your turn before the story goes on.",
    ],
  },
  {
    title: "When you cannot do something",
    tags: "locked disabled watching observer spectator permission read only",
    lines: [
      "A button you cannot use is greyed out, and the screen says why.",
      "If you are only watching, you can read and look, but not act.",
      "Sometimes the game waits for a choice. Once it is made, you can go on.",
    ],
  },
  {
    title: "If the connection drops",
    tags: "connection offline reload stuck retry network",
    lines: [
      "Nothing is lost. Your words stay in the box.",
      "If a turn seems stuck, use the button under the story to check on it.",
      "The game never sends the same turn twice.",
    ],
  },
  {
    title: "Keys, colours and small screens",
    tags: "keyboard shortcuts accessibility help dark light contrast phone mobile",
    lines: [
      "Press ? to open this guide, and Escape to close it.",
      "F6 moves between the parts of the screen.",
      "The sun or moon at the top switches between light and dark.",
      "Tools, then Display, has more colours, high contrast among them.",
      "On a phone, the box where you write stays below the story.",
    ],
  },
];

export function PlayHelp() {
  const [query, setQuery] = useState("");
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = topics.filter((topic) =>
    words.every((word) => `${topic.title} ${topic.tags} ${topic.lines.join(" ")}`.toLocaleLowerCase().includes(word)),
  );
  return (
    <section className="atlas-help" aria-label="Player’s guide">
      <p className="atlas-help-intro">How to play, a little at a time.</p>
      <label className="atlas-help-search">
        Search the guide
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Try map, fight, invite…"
        />
      </label>
      <p role="status">
        {matches.length} {matches.length === 1 ? "topic" : "topics"}
      </p>
      {matches.length === 0 && <p>Nothing matches. Try fewer or simpler words.</p>}
      {matches.map((topic) => (
        <article key={topic.title}>
          <h3>{topic.title}</h3>
          {topic.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </article>
      ))}
    </section>
  );
}
