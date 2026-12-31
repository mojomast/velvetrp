# Autonomy and the living world

This page describes how the AI runs a campaign without a human game master, and how player actions change the world.

## Autonomy levels

Each campaign has one autonomy level. A campaign with no stored setting is `assisted`.

- **assisted** keeps the original behaviour. A free-form declaration that no advertised tool covers is held with a short reason.
- **autopilot** rules on free-form attempts, plays enemies and allied heroes, ends fights, runs Director beats, and asks for confirmation only before item loss or gifts (a ruling, which cannot ask, refuses to take an important item), abandoning a quest, character progression, consuming an item that has no supported effect, and GM overrides.
- **full** does the same and asks only before GM overrides and no-effect consumes.

Only the GM can change the level. The repository reads it from the database for every proposal; callers and the model cannot supply it. `maxBeatsPerTurn` (0 to 5, default 1) caps the Director beats that follow a turn. A Quick adventure starts at `autopilot` with the AI Director on.

## What happens in a turn

The attempt lane runs only in a campaign that is not `assisted`. Routine observation such as "I look around" is never ruled on.

1. **Attack declarations come first.** A declaration that names a valid target starts combat before planning, at every level. An attack the server refuses is held with a player-readable reason, unless the initiator is not authorized; then the turn continues unchanged. Throwing, tossing, hurling, flinging or lobbing something at a target is an attack only when the thing is a weapon or a hard or harmful object (a knife, rock, mug, chair or torch, for example). A thrown rope or coin is left to the ruling.
2. **Exact tools are offered, minus raw dice.** The planner keeps the exact tools. The raw check and dice tools are withheld unless the declaration explicitly asks to roll. The same request also offers `submit_attempt_ruling` with the scene data.
3. **The planner answers.** It calls an exact tool, submits a ruling, or stops for talk. An exact action beside a ruling wins; a ruling beside a read wins. The deterministic rest and commerce follow-ons also outrank a ruling.
4. **The fallback ruling.** If the planner answered a concrete action with prose or an unusable ruling, the server makes one more structured call that is forced to answer with `submit_attempt_ruling`. Questions, talk and routine observation never cost a second call. The ruling sees the declaration, the scene, the actor sheet, the player-safe world state and, labelled as private, the GM facts. The ruling is one of `conversation`, `automatic`, `check`, `impossible` or `clarify`, with a summary, a reason, an optional list of steps, a check shape and separate effect lists for success and failure.
5. **The ruling is saved before any dice are rolled.** A stored ruling is never asked for again, so a resumed turn continues from it.
6. **Grave danger is named first.** Below `full` and outside a fight, a ruling that could deal a serious or deadly wound, or any wound that could leave the hero on their last legs, is not rolled yet. The turn ends with what is at stake. "Go ahead", or the same declaration again, rolls that stored ruling on the next turn without another planning call. Anything else, or having moved on, drops it. A declaration that already accepts the danger ("no matter the cost") is not stopped. Somebody badly hurt who went ahead within the last ten turns is stopped again only for a serious or deadly wound.
7. **The server rolls.** Any model-supplied totals, DCs or modifiers are discarded. An `automatic` ruling uses the success list.
8. **The effects commit.** The matching effects and the result commit in one transaction. A repeated commit for the same turn replays the stored result.
9. **Narration.** The narration step receives the attempt receipt and the current world state. A `conversation` ruling commits nothing and falls through to ordinary conversation narration. An `impossible` or `clarify` ruling becomes a hold with its reason.
10. **New details.** The narration call of an original turn may list up to four new minor details (`newDetails`), recorded as public facts only when that same response supplies the accepted narration. Malformed entries are dropped. It never supersedes an existing fact and never blocks or fails the turn.

A request re-plans a superseded proposal at most three times, then holds.

If the ruling call fails, times out or returns something unusable, the turn keeps the old hold. The turn is never failed because of it.

## What the player picks

A turn may carry picks from the character sheet or the screen (`sheetReferences`): a skill, a weapon, a thing, a spell, a person. The words decide what happens; a pick only decides with what, how and at whom, and never starts an act. In an autonomous campaign the planner, the standalone ruling and the narrator are told of them in a few words, and the server sees to it that they count (`server/src/autonomy/picks.ts` and `pickedRuling.ts`).

- **A skill or an ability.** A ruled check is rolled with it, trained or not. Two kinds of act are the exception, because the pick plainly cannot help there: knowledge (Arcana, History, Nature, Religion, Intelligence) moves nobody by hand, and bodily skills do not help to remember something. "What changed" then says that it was no help. An automatic ruling stays without a roll. A picked ability leaves the ruling's skill in place when that skill rests on it.
- **A weapon.** It is taken in hand for an attack, a trick or a threat, in a fight or out of one, and what was in that hand is put away; a shield stays on the arm. A fight then goes on with the ordinary legal actions of that weapon. If it needs both hands and there is a shield on the arm, the player is told so before anything happens and keeps the turn.
- **A spell or an ability.** Its exact row is taken when words and picks leave exactly one, even if the model answers otherwise. If no slot or use is left, the player is told why before anything is spent, and keeps the turn. A spell the exact tools cannot carry out here is ruled on, as before.
- **A thing.** Dropping, giving, using, selling and putting away act on that very entry, never on another of the same name. When the words give or drop it and the ruling forgot to say so, the server adds it. Item loss still asks for confirmation, and a ruling still never takes an important item.
- **A person** (`{ section: "people", key: <public name> }`): somebody present, a follower, another hero or an opponent. The server looks the name up among those the hero can see and refuses anybody else in the same words, hidden or not. Attacks, tricks, deeds, gifts, sales and invitations go to them, unless the player's own words name the one the ruling chose. With several people picked, attacks in a fight are limited to them and the rest is left to the words.

Something that is gone by the time the turn is planned ends the turn with a plain reason. In an assisted campaign picks are only context for the planner and the narrator, as before.

The play sheet (`GET .../actors/:actorId/play-sheet`) is one read of everything a player can pick, with the exact reference for each entry. Its numbers come from the functions that make the rolls, and `can` lists what makes sense at that moment.

## Success, narrow success and failure

- Missing the DC by 1 to 3 is a narrow success, stored as `partial`. Everything in the success list happens, plus one price: the ruling's own `cost`, else the first suitable failure effect with any wound softened, else ten minutes. A stealthy act that narrowly succeeds still goes unseen.
- After a try that failed, the same hero's next medium check is rolled as easy. The model calls most tasks medium, which a low-level hero loses more often than not; this keeps a run of bad rolls from becoming the whole story. Hard checks stay hard.
- A roll that would kill or capture somebody, or start or end a fight, is won outright or lost. So is every roll made as a combat action.
- A failure with no effects of its own takes ten minutes.
- The ruling is given the campaign's session zero limits, whether the planner makes it or the fallback call does.

## Aims and ties

- When a player commits to something bigger than the scene ("I'm going to take over the docks"), the ruling adds `goal.set` with a title and two or three steps. The server stores it as an active public quest whose id marks it as that hero's own, so it shows in the journal and the objectives list. A hero has at most three open aims.
- `goal.step` marks a step achieved, in any order and by any means. It is never applied on a failed roll. A step won with a roll pays 25 experience per hero level, and the last one 50 more per level. One ruling pays once, a step reached without a roll pays nothing, and milestone campaigns pay nothing.
- `goal.drop` gives an aim up. An aim is taken on or given up even when the act it came with fails, because it is the player's choice. Exact quest tools never advance or abandon an aim, and a scheduled event cannot touch one.
- The goal, ideal, bond and flaw on the hero's character page, and their aims, are given to the ruling, the narrator and the Director. They are told to let the world touch them where it fits, and never to decide what the hero feels or does because of them.
- Rewinding past the moment an aim was taken on gives it up.

## People and places from the story

- Every ruling answers two questions in its `scene`: where the act leaves the character (`endsAt`), and which single people take part whom the campaign does not know yet (`people`). The server turns the answers into the effects below. The people are met whatever the dice say; the party moves only when the act works, and never out of a fight.
- `endsAt` is always a name: the present place while the character stays. The server settles what it means. The present place, a side of it or something one stands beside (the cart, the gate, a bell-post) is no move. A corner that only one place next door is known for leads there.
- When the answer says the character stayed, the player's own words can say otherwise. If the ruling moves somebody and the player goes with them ("come up with me", "I lead him back"), both go. If the player speaks from a place next door, by its name or by a hyphenated thing only that place has ("I put my back to the bell-post"), the character is taken to be there. Speech, questions, wishes and glances do not count, and a captive is not freed this way. Somebody asked along on a journey arrives with the character; when no road is open, neither of them goes.
- The narrator is told where the character is when the turn ends. If the accepted prose still walks them to another known place that a road leads to, the record follows the prose, with the usual time for the journey. Such a move is not listed under "What changed".
- `npc.introduce` creates a public person where the hero stands, with the game master's one-sentence description. `place.introduce` creates a public place with a way there and back, and moves nobody. Other effects in the same ruling may use the new name wherever an id is asked for; the server introduces first and then fills in the id. A person who joins sets off with the party, and one met on a journey is met where it ends.
- A crowd is not a person. Names such as "crew", "onlookers", "the others" or "guards", and clothes such as "apron", are never introduced, whoever uses them.
- Names are compared without articles, case or punctuation, so "the Yard Foreman" and "yard-foreman" are one person. Somebody already there is not made twice. A person the story made earlier can turn up again elsewhere. A person the campaign prepared cannot be summoned this way, and neither can the dead, the captured or anyone hidden.
- A known place that is not next door is reached over the open roads in between, up to six legs in one journey. "I go to Sosh" leads to where Sosh is; if nobody can place them, the trip is refused instead of inventing a place with their name.
- The narrator's own newcomers count too: a `person-...` detail becomes a person and a `place-...` detail a place close by, one of each per turn, and only when the narration really uses that name. `heard-of-...` stays a plain detail about somebody only spoken of.
- A fact about something the campaign does not know is kept as a detail of the current place, with the unknown name in front of its predicate, instead of being refused.
- A scene holds at most 12 people before the story may not add another, and a place at most 16 ways out.
- People and places stay in the campaign after a rewind, but the people are no longer present.

## Clues and second chances

- A ruling on an act that looks for something (searching, asking around, following tracks, working something out) names one `clue`: a waiting one by its `clueId`, or a new one in words. The server records it as a public campaign fact when the act succeeds ("Clue found: ...").
- When the roll fails, the clue is kept in the attempt's stored result and nobody is told. The next rulings get it privately, marked `missed`, with a request to welcome another way to it. Winning a search (investigation, perception, insight or survival) in the place where a clue was missed finds it even if the ruling names none.
- If it is still not found after four more completed turns, the next improvised act outside a fight turns it up, whether that act works or not ("Something missed earlier comes to light: ..."). Exact tools, plain talk and fights do not trigger this. Failing at the same clue again does not start the wait over.
- The prepared story's own public clues are offered the same way: anywhere once their scene is open, and otherwise only to a hero standing where the clue lies. Finding one marks it as discovered and opens its scene. The Director can still reveal them. Clues prepared for the game master only are never offered.
- Finding a clue does not by itself call the Director in, although the fact is major.
- Misses are read from the visible timeline and finds from the world's facts, so a rewind undoes both. The same goes for a prepared clue marked as discovered. Assisted campaigns are unchanged.

## Plans of other people

In an autonomous campaign, people who are not heroes want things and work on them whether or not the heroes look their way.

- After the first completed turn, and every fifth one after that, the server checks whether fewer than two plans are under way. If so, it makes one background model call for the missing ones. This is the only extra call. With `maxBeatsPerTurn` at 0 no plans are made. A failed call is ignored and tried again at the next check.
- A plan belongs to one living person outside the party. It has an aim and two to four steps. Each step has what the person really does, which only the ruling sees, a sign that anyone might notice or hear of, and optionally a place it takes them to. A plan with a sign that names somebody hidden is refused.
- The server takes a plan's next step after five completed turns, or as soon as eight hours of world time have passed since the last one, inside the next improvised act outside a fight. At least two turns lie between any two steps. The sign is told as "Meanwhile: ..." and kept as a public fact, and the truth as a secret one. The last sign is a major fact, so the Director takes notice.
- The person moves to the step's place, but not while standing beside a hero or travelling with the party. Nobody keeps a timetable: night puts people to bed where they are, and moves nobody.
- A ruling names in `plan` how an act touches a plan. `setback` costs it five more turns, and a second one ends it. `stop` ends it at once after a won roll and is a setback otherwise. `help` takes the next step now. None of them counts when the act fails. Until a sign was seen, or if the person is hidden, the player is told only of "somebody's plans".
- A plan waits while its owner is out cold or held (see below), and ends when they die or are captured for good.
- Progress is a secret fact with a pointer to the command that made the plan, so a rewind takes back both the steps and the news of them. Rulings and the Director can neither create a plan nor move one through effects.

## Day and night

In an autonomous campaign the server works out the day and hour from the minutes the world has counted; minute 0 is 08:00 on day 1. Dawn is 05:00 to 07:00, day to 18:00, evening to 21:00 and night to 05:00. Nothing is stored, so a rewind turns the sky back by itself.

- The ruling, the narrator, the Director and the plan writer are given `time` (day, clock to the quarter hour, words such as "late evening", and phase) and told to keep to it. The world state route returns it, and the play page shows it under the place name.
- A turn that carries the world into another part of the day says so under "What changed": "Night falls", "Dawn breaks", "Daylight comes" or "Evening falls".
- "I wait until morning", "I sleep till dawn" and the like: when the ruling passes time, or simply lets it happen, the server replaces the minutes with its own sum. Morning is 07:00, dawn 05:00, noon 12:00, evening or dusk 18:00, nightfall 21:00, midnight 00:00. It does nothing in a fight or after a failed roll, and only the player's own waiting counts.
- At night an ordinary shop is shut. Buying from one through the exact vendor tool costs half as much again, and the player is asked first at every autonomy level. A ruling on trade there is a check, to knock somebody up. Inns, taverns, healers and guards never close; they are told apart by the words of the shop's name and the keeper's name and role.
- At night, prepared people are `asleep` in a ruling's scene, unless they are guards, innkeepers or healers, travel with the party, have a plan under way or are captives. People the story brought in are up. Waking somebody is possible, and they do not thank the hero for it.
- At night a ruled Stealth check outdoors or in the dark has advantage, and a Perception check that relies on sight has disadvantage; advantage and disadvantage cancel. The receipt says so. Lit rooms are told apart by the words of the place's name and description.

Assisted campaigns have no time of day.

## Beaten, bound and spared

In an autonomous campaign a brawl need not be a killing. What becomes of a beaten person is one secret fact on them, `fate-state`, which no effect can write and nobody is shown, so a rewind takes it back.

- **Out cold.** A person brought to 0 by a melee blow or a trick is out cold instead of dead. They die when the player's words on that turn say so (kill, murder, finish him, cut her throat), or when the last blow was a shot, a throw, a spell or a crushing trick. Followers' and allied heroes' melee blows follow the same rule. Beasts, undead, constructs and nameless monsters die as before. If the party loses the fight, its opponents look after their own.
- They stay where they fell and cannot act, fight, trade, join or notice anything. Attacking somebody who is out cold or tied up starts no fight: it is a killing when the player means it, and otherwise only rough handling that onlookers judge.
- They come round after an hour of world time, or when roused, and trust the hero who beat them less and fear them more. If no hero is there by then, they are up and free, and only the game master is told. If one is, they are awake but still at the heroes' mercy until the heroes leave.
- **At the heroes' mercy.** The same goes for an enemy who surrenders in a fight. Attacking one who is awake and unbound starts the fight again.
- **Captives.** Somebody out cold or who gave up can be bound. `captured` through a won check in a ruling makes a captive too, instead of taking the person out of the story. A captive stays where they are and can be questioned once awake. They travel only when taken along, and then fight for nobody.
- While somebody here is in such a state, the ruling sees it as their `state` and answers one more question, `fate`: `bind`, `wake`, `release`, `take-along` or `finish`. The server applies it when the act works. `bind` on a captive who was taken along leaves them behind, tied up. `finish` is a killing, with its witnesses. `release` is a kindness, and leaves a mark that can come back later.
- A plan waits while its owner is out cold or held, and ends only when they die or are captured for good.

## What a fight is about

In an autonomous campaign a fight can have one goal besides blows. It belongs to the fight, not to one hero, so the acts of every player count.

- The first ruling in a fight, or one on words that may start a fight, decides it in `fightGoal`. Most fights are plain brawls (null), and nobody asks again. A plan of somebody in the fight or an aim of the hero that is at stake is a reason for a goal. An exact attack is not a ruling, so the question waits for the first improvised act. A duel has no goal.
- `hold`: stay standing for the given rounds (3 to 6). `stop`: three won acts undo what the enemies are doing before the rounds are over; a lone hero gets at least five. `reach`: three won acts bring the heroes to a thing or away. `protect`: a person who is here must not go down; they stand with the heroes from then on and can be struck. `break`: when the named leader is down, the others give up; it needs at least two enemies. A goal that makes no sense here, such as protecting somebody who is absent, leaves a plain brawl.
- `goalStep` says whether an act works toward `hold`, `stop` or `reach`. It counts only on a won check, and a trick only when it lands. For `hold` it is worth one more round, once a round.
- The server counts. "Hold the door: round 2 of 4" appears under "What changed", on the combat page beside the round, and in what the ruling and the narrator are given.
- **Met.** The fight ends as won even while enemies stand, and they pay like beaten ones. After `hold` and `reach` they draw off to a neighbouring place; after `stop` and `break` they are at the heroes' mercy. A plan of somebody who fought ends after `stop` and suffers a setback otherwise. Winning the fight by blows meets an open goal too. A truce or a defeat drops it.
- **Failed.** When the rounds for `stop` run out or the protected person goes down, a major public fact says so and the fight goes on.
- The goal and its count are one secret fact per fight, which no effect list can write and a rewind takes back.

## Choices that come back

- A ruling writes in `mark` what an act leaves behind that somebody could bring up later, such as a promise, a debt, a theft or somebody helped. If it names a deed but no mark, the summary of the act is kept. A failed act leaves no mark, unless it was a harmful deed. The player is not told.
- After five completed turns the oldest mark is offered to the ruling as `earlierChoice`. The ruling answers in `comeback` how it returns in this very moment, and the server records and tells it: "An earlier choice comes back: ...". If the moment is wrong the ruling leaves it out, and it is offered again next turn. Each choice returns once, at least five turns lie between two returns, and after 40 turns it is forgotten.
- Nothing returns in a fight. Only one thing comes to the hero unasked in a turn: an earlier choice first, then an old clue, then somebody's plan.
- Marks and returns are read from the attempts on the visible timeline, so a rewind undoes both.

## Companions

In an autonomous campaign the people who travel with a hero stand for something. A companion is a follower, or a hero standing with them whom nobody plays. A hero another player controls, or one who has taken a turn, is a person and never a companion.

- Each gets two or three principles, one want and up to three skills, once. The plan writer's `world-plans-v1` call describes whoever has none yet, at its usual times, even when both plans are taken. A principle is tagged with the deeds it is for or against: theft, violence, killing, threat, kindness, destruction, promise-breaking and sparing. Until then a follower goes by the first deed they saw the hero do. All of this is secret until it is said aloud.
- The server decides how they take a judged deed. Releasing somebody counts as sparing; betraying, or breaking a word or promise in the player's own words, counts as promise-breaking. Against a principle costs 8 trust, for a follower beyond what any witness takes away; a hero companion's trust is kept beside their principles. Upholding one adds 6, up to 50. Only one companion says something, at most once in three turns, and what was said becomes public.
- Below `full`, a killing in cold blood, or robbing or attacking somebody helpless, is first objected to by a companion whose principle forbids it, through the same confirmation as grave danger. "Go ahead" does it and costs their trust.
- At -10 trust they warn that they are close to leaving. A follower at -20 leaves at the next loss of trust after that warning, saying why, and a hero companion stays behind instead of travelling on. Nobody leaves without the warning.
- At 25 or higher a companion who is there helps unasked, once a day each, with a roll their skills or principles fit: it has advantage, and "What changed" says so. Not in a fight.
- After ten turns together their want comes back the way an earlier choice does, when no earlier choice is due. It is added to the hero's aims as "Help ...", which may be given up like any aim. Achieving it adds 20 trust.
- The world state panel lists each companion's voiced principles and one word: devoted, friendly, wary or close to leaving.

## What changed

Under each finished turn the story page lists what it changed, such as money, wounds, belongings, attitudes, places, quests and news. The lines come from the turn's committed receipts, in the `changes` field of the transcript, and hold only what players may know. A turn that changed nothing shows no list. Blows in a fight stay with the combat receipts, but who was left out cold is listed.

## The story so far

A player who opens a room two hours or more after its last turn is shown a short recap, headed "Previously", at the end of the conversation: up to five sentences of the latest summary, where the heroes are and with whom, the last thing somebody did, their open aims, and clocks still running. A device that has never shown the room gets it too, from the third turn on. "Go on" or the next turn puts it away. The full recap, with the earlier summaries and the last few turns, is always available in the Journal tool. It is read from what is already recorded, so opening a campaign makes no model call, and it holds only what players were already told. A rewind takes the abandoned turns and summaries out of it. Summaries are written every 12 turns; before the first one the recap has the last few turns alone.

"End for today" in the Tools menu sums up one sitting (everything since the last break of four hours) from the same kind of records, again without a model call: up to six turns that mattered, a line somebody said, people met, rolls, and what is still open. From there, or with "Replay" on the campaign's page, a player saves the whole story as one HTML file that plays by itself and asks no other address for anything. It holds what that player could read and nothing else: no ids, no account names, no dates of the real world. Turns and heroes' names can be left out before saving.

## Effects and guardrails

A ruling may carry these effects:

- `fact.set` and `fact.retract` for facts about an NPC, location, item, route, faction, quest, actor or the campaign
- `entity.status` for NPCs, locations, routes and shops
- `npc.attitude` for affinity, trust and fear changes of up to 20 points
- `npc.move` to move an NPC to a location or out of the scene
- `npc.join` and `npc.leave` for an NPC who travels with the party, or stops
- `item.take`, `item.gain` and `item.sell` for carried mundane items; `item.take` can hand something to a companion standing there
- `clock.create` and `clock.advance`
- `event.schedule` for a later consequence
- `time.advance` for elapsed world time
- `encounter.start` and `encounter.end` for combat
- `actor.harm` and `actor.heal` for the acting character's wounds
- `condition.set` and `condition.clear` for poisoned, exhausted, frightened, blinded, an injured arm or an injured leg
- `money.pay` and `money.gain` for whole coins of the character's main currency
- `party.travel` for going somewhere else, including places nobody prepared
- `npc.introduce` for somebody the story brings in who is here now, and `place.introduce` for a place one could go to next

The guardrails are these:

- Every effect is checked against a strict schema. A list holds at most six effects. A scheduled event may carry at most three effects, none of which can take or gain items, move money, change wounds, travel or start a fight.
- Each effect runs in its own savepoint. An invalid effect is rejected with a reason and the valid effects still apply.
- An NPC can be made `dead` or `captured` by a ruling only through the success effects of a check. Anywhere else, including inside a scheduled event, the server drops the status. The exception is somebody already at the heroes' mercy, whose `fate` needs no roll.
- Below `full`, a ruling cannot take an important item: one that is equipped, magical, or priced at 10 gold or more. Every dropped or given item counts as `important-item-loss` in the confirmation policy; this narrower definition applies only to rulings. The catalog records no rarity, so rare items are caught by their magic binding or price. The receipt says the character still has the item and asks the player to drop or give it explicitly. At `full` it is taken.
- A gained item is matched by its words to an ordinary catalogue item, so a stolen dagger is a dagger in the pack that can be equipped, dropped, given or sold. Magic items are never matched. A label that says the thing is broken, fake or only a part of something is not matched either.
- What the catalogue does not know becomes a keepsake: a plain public fact on its owner. It has no bonuses, but it is counted, and a ruling can sell it, hand it over or lose it. A `fact.set` or `fact.retract` about what a character carries is refused, so belongings change only through item effects.
- One ruling can hand over goods worth up to 10 gold for free, up to 50 after a successful check, plus whatever was paid in the same ruling. Anything dearer is refused with a reason. A full pack refuses too.
- The server sets the price of a sale: half the catalogue price, at least one coin, and one coin for keepsakes. The ruling's own `money.gain` is dropped. Equipped and magical items cannot be sold this way, nobody trades in a fight, and a buyer whose view of the hero is -20 or lower refuses. Below `full`, an item priced at 10 gold or more is sold only when the player's own words name it.
- The model names how bad a wound is; the server rolls it as a share of maximum health: minor 5-15%, moderate 15-35%, serious 35-65%, deadly 65-120%. A ruling always leaves at least 1 hit point, at every level, so only combat can bring a character down. It cannot change wounds during a fight.
- Healing and gaining money need the success effects of a check. Healing works once per 60 world minutes, and a gain is at most 50.
- A condition is a public fact about the character. It removes advantage from, or puts disadvantage on, the checks it hampers in later rulings. It ends when cured or when its time runs out. It counts in fights too (see Combat on autopilot), but not yet in the exact SRD check tool.
- A payment is settled before the ruling's other effects. If it is refused, none of them happen, and the receipt says why. The character must be able to afford it. Below `full`, a payment over 10 is refused unless the player's own words name the amount in digits.
- `party.travel` moves the character and the companions standing with them, unless another person plays that companion. A name that matches a place next door goes there. A new name creates a public place with a road each way. A turn holds one journey and nobody can leave during a fight. It takes an hour, or 10 minutes to a place the server made close by (`near`). A name that matches a hidden place is refused without saying so.
- An NPC who has joined comes along on every trip, in the same commit as the journey. They refuse to join once their view of the hero is -20 or lower (see Witnesses and reputation), once their own trust is that low they are warned about and then leave (see Companions), and they leave if they die, are captured, flee or fight the party. A party holds at most six. If the player asks someone who is there to come along and the roll succeeds, the server records it even when the ruling leaves it out. Followers standing with the party fight beside it (see below).
- Companions come along on ordinary trips too. "I go to the market", which the server resolves without planning, and a route the model picks both move the whole party in one journey. On a direct trip the hero goes alone if a companion may not take that road.
- Heroes of different players travel by their own turns. A hero who takes exactly the way another hero took on one turn, and stood at its start when that hero left, walks with them: the journey costs no further world time, and the receipt says that they arrive together. The other hero must have arrived within the last six completed turns.
- During a fight a ruling can pass at most 5 minutes. Longer rests, meals and waits are refused with a reason.
- A declaration that states a deed is always ruled on. If the model calls it conversation, it is asked once more without that option, so a repeated stunt is rolled again.
- The narrator may not state a dice total unless the server rolled one. An arrival scene that never names the place is kept, and the server adds the name.
- The ruling sees the other heroes in the scene as `companions`, separately from NPCs.
- The model is told to act on the likeliest reading. It may ask the player to clarify only when a wrong guess would cost something they cannot get back.
- GM-only NPCs who are present are listed for the ruling only under the private label. If a ruling's summary or reason contains the name of a hidden NPC, hidden location or GM-only clock, or a GM-only fact value of 12 or more characters word for word, the server replaces that text with a neutral sentence before saving it.
- An effect whose public text (a fact value, clock name or completion text, scheduled summary or gained item label) would publish one of those is dropped. The exception is a successful check that sets a public fact about the same subject as the secret.
- Identifiers are checked against the campaign. Summaries use public names, never IDs. A GM-visibility effect returns no summary, so players never see it in a receipt.
- In an attempt, NPC effects apply only to NPCs present in the scene, and attitude changes apply to the acting character.
- The model never supplies dice, totals or DCs.
- The attempt row moves from `ruled` to `committed` once and is never deleted. Reconciliation facts are always stored as minor and public.

## World facts, statuses, clocks and events

**Facts** have a subject, a predicate, a value, a visibility and a significance. Each subject and predicate has at most one active fact. Setting a fact supersedes the previous one, and retracting one supersedes it too. Rows are never deleted.

**Statuses** are kept per entity. An NPC can be `alive`, `dead`, `captured` or `fled`. A missing row means the first value of its kind. When an NPC stops being alive, it leaves every room where it was present, its bound shops close, and a major fate fact is written. The fact is public unless the NPC is hidden.

**Clocks** have 2 to 12 segments and advance by 1 to 3 at a time. Completing a clock writes a major fact named after it, with the clock's completion text. A clock with a minutes-per-segment setting also advances as world time passes.

**Scheduled events** wait a set number of minutes. When `time.advance` passes their due time, each fires once.

Travel, rests, Director beats and `time.advance` all move world time. The server ticks clocks and events once for each stretch of elapsed time.

The player-facing projection holds at most 40 facts, 20 statuses, 8 clocks and 3 recent summaries, within 6,000 bytes. The player view never includes GM rows. Facts about the current location, the acting character and the NPCs present are ranked first.

## Witnesses and reputation

In an autonomous campaign, what a hero does in front of people changes how they are treated.

- **What counts.** A ruling may name one deed: theft, destruction, violence, threat or kindness, and the person it was done to. The model only names it. A killing is never named; it follows from someone dying. Damaging or destroying a place counts as destruction even when the ruling does not say so.
- **Who saw it.** The server takes everyone standing with the hero before the act happens. A successful Stealth or Sleight of Hand check goes unseen. With nobody there, nothing is recorded.
- **What they think.** Each witness loses trust: 6 for a threat, 8 for theft or violence, 10 for destruction, 12 for a killing. A victim feels it twice as hard, up to 20. Kindness earns 4, until a person's trust reaches 30. A person whose attitude the same ruling already set is left alone.
- **Factions.** The victim's faction and those of the witnesses record the same change as reputation. Members of a faction at war with the victim's do not hold an attack or a killing against the hero. A faction's opinion moves each member's view of the hero by at most 20.
- **News.** When world time passes, people in the hero's current place may have heard of recent deeds. About half of them do, and they take it half as hard. A person reacts to each deed once.
- **Attacks and deaths.** Starting a fight with an NPC counts as violence. If that NPC dies in it, the death is held against the hero who struck first. An NPC killed in a fight somebody else started is not.
- **Effects.** At a combined view of -20 or lower a person will not join the party, and a shopkeeper will not trade. The ruling and the narrator see each present person's attitude and up to two of the deeds they remember, and are told to act on them.
- **Ruined places.** When a place is destroyed, everyone leaves for a neighbouring open place, or leaves the scene if there is none, and the shops they keep close. Followers stay with the party.

Any other act that needed a roll is remembered by whoever saw it, without judgement. An NPC's allegiance comes from the generated world when it is saved. Campaigns created before this was added have no memberships recorded, so only personal trust applies until the GM adds them.

## The law

In an autonomous campaign, crimes that somebody saw have consequences beyond a bad name. The state is kept as facts on the hero and on whoever comes for them, so a rewind takes it back. No effect list can write it.

- **Crimes.** Theft, destruction, violence and killing are crimes when at least one witness could tell of them. The dead, followers and captives cannot. An unseen deed is none, nor is violence against somebody who started a fight with the heroes, nor a duel between heroes. A victim's death turns the violence before it into one killing.
- **Telling takes time.** The law hears of it after two completed turns or 30 minutes, whichever comes first. Rounds of a fight do not count. Until then the hero can win a witness over (a regard of 20 or more), frighten them (fear of 40 or more), take them captive, or talk, threaten or bribe them into silence: a won Persuasion, Deception or Intimidation check, or money that changes hands, when the player's words are about keeping quiet. If nobody is left to tell, the crime is forgotten. A witness who is out cold tells once they are up.
- **Wanted.** Then everybody can read where the hero is wanted, for what and at what fine, under "What changed" and in the World state panel. It holds for the place and for places up to two known roads away. Fines are 10 gold for theft, 20 for destruction, 25 for violence and 100 for a killing. They add up to at most 150, which three days in a cell make up for. A fine shrinks by a tenth every full day without a new crime and is forgotten below 5.
- **A visit.** Somebody of the law comes while the hero is in that area, at least six turns apart, never into a fight, and only when nothing else comes to the hero that turn. It is a guard, constable or the like from nearby if there is one, else a new "Watch Officer". Two come for a killing. In a campaign whose places were made by hand nobody new can be brought in, so only an existing officer comes.
- **The answer.** While they wait, the ruling says in `law` what the hero's act answers. Merely asking them something is conversation, and they go on waiting.
  - `pay` takes the fine and ends the matter. Without enough money nothing happens and they still wait.
  - `come-quietly` costs a day for every 50 gold, at least a night and at most three days. Stolen goods still in the pack go back, unless they are equipped. Wounds are tended, and other crimes seen in the area are settled too.
  - `talk-down` is always rolled, once per visit. Won, it halves the fine, or clears one of 25 or less.
  - `resist` starts a fight with everybody who came. Violence against them is a crime of its own, and killing them ends nothing. If the law wins, the hero wakes up after serving the time, and the matter is closed. After a fight the next visit starts with words again.
  - `leave`, no answer, or going elsewhere raises the fine by a quarter. The third visit says that they will not be sent away, and leaving then starts the fight.
- **Handing somebody over.** With an officer present, `fate` offers `hand-over` for a captive who attacked the heroes first or whom public facts call wanted. The captive leaves the story, and the officer trusts the hero more.

## Party defeat

When no allied hero is left standing in an autonomous campaign, the server ends the fight. Fleeing is not a defeat. If every hero is dead, a major fact records that and nothing else happens. Otherwise the server decides once for everybody who fell, from who won, with no model call, and records it in one major public fact. Survivors have 1 hit point, or a quarter of their maximum after a rescue, and eight hours pass (a cell takes its own time). The first of these that fits applies.

1. **The law** (the winner is an officer the hero resisted): the usual sentence, and the bounty is cleared.
2. **A companion still standing** (a follower at that place who did not fall or turn on the party): carries them to a neighbouring place when there is an open road. Nothing is taken.
3. **A grudge** (a person the campaign knows who regards a fallen hero at -20 or lower, whose plan a hero set back or stopped, or whom a fallen hero attacked): captivity.
4. **Anybody else who is a person**: robbery. Each fallen hero loses a third of their coins (at most 100, never the last 5) and at most one spare thing worth 10 gold or less. A robber the campaign does not know takes coins only.
5. **Beasts and mindless things**: somebody friendly at that place finds them and is owed a favour, else they wake where they fell.

A spare thing is unequipped, mundane gear or a tool. Weapons, armour, magic, casting focuses and ammunition are never taken.

**Captivity.** The captor keeps the hero's spare things at that place and asks for an apology or a price. Nothing blocks movement. While there is something to do about a captive or about taken things, the ruling says in `captor` what the act does:

- `escape` is a check. Won, the captive is free but the things stay behind.
- `bargain` is a check. Won, the captive is let go with their things, or the things are handed back.
- `pay` takes the price and returns the things. Without the money it is refused and costs nothing.
- `reclaim` takes things back, with a check unless whoever has them is beaten.

Another hero standing there can do any of these for the captive. A lost roll while somebody is held costs a day. After three days the captor lets them go, takes the price as far as the purse allows, and returns the things. A captive who walks away by any other means is free, and so is one whose captor is beaten, dead or gone. A captor or robber who is beaten gives up what they had. All of this is kept as facts, so a rewind takes it back, and no effect list can write it.

A defeat can also come back later as an earlier choice.

At every level, a dead character's declaration returns the `campaign-over-for-character` hold, which asks the player to create or choose another character.

## Director beats

After a completed original turn in an autonomous campaign, with the Director in `ai` mode and no active encounter, the server runs up to `maxBeatsPerTurn` beats in the background, but only when there is something to do. The trigger is read from the database without a model call:

- the scene was never opened
- world time advanced, or a clock or scheduled event completed
- a major fact or an entity status changed (not by the Director itself)
- the party arrived somewhere
- a fight finished and its outcome was recorded
- a lull: two consecutive turns with no committed change since the last beat

Beats are serialized per room and keyed to the turn, so a replay adds nothing, and a failed beat never affects the turn. If the player acts while a beat is still running, the new turn waits for it (up to 15 seconds) before planning, so a plan is never made against a world that is about to change. A beat normally costs one model call: the server reads the grounding first and sends it with the choice, with the unchanging story at the front so a provider can reuse its cache. If that would not fit, the Director reads for itself in up to two extra rounds, as it does in an assisted campaign. A lull beat is skipped for a turn after two ambient-only beats in a row.

Every 12 completed turns the server writes a scene summary, and every eight scene summaries it writes an arc summary. Both have a plain deterministic fallback. The newest summaries appear in later prompts.

## HTTP endpoints

- `GET /api/rpg/v1/campaigns/:campaignId/autonomy` returns the level, beats per turn and revision.
- `PUT /api/rpg/v1/campaigns/:campaignId/autonomy` takes `{ level, maxBeatsPerTurn, expectedRevision }`. A stale revision returns `409 RPG_AUTONOMY_STALE`.
- `GET /api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/play-sheet` returns the sheet a hero is played from (see What the player picks).
- `GET /api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/world-state` returns the player-safe projection.
- `GET /api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/replay` returns the whole story turn by turn, as the signed-in player has read it: what was said, told and rolled, and where everybody was and how they fared after each turn. It is worked out from the records, so nothing extra is stored and a rewound stretch is not in it.
- `GET /api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/story-so-far` returns the recap, or `null` when there is none.
- `GET /api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/table-view` returns what the play screen shows beside the story, as the signed-in player sees it.
- `GET /api/rpg/v1/campaigns/:campaignId/commands/:commandId/receipt` returns a public receipt. For an attempt, it returns the summary, ruling, check and public effect summaries.

The full contract is in the [API reference](api.md).

## Combat on autopilot

- Enemy turns and allied heroes play until the declaring hero has a real decision, up to 24 steps per call. A dying hero's death saves are rolled automatically.
- An allied hero is played for its person only if nobody controls it, the declaring player controls it, or the GM or owner controls it and that hero has never declared a turn in this room. Otherwise the fight waits. Another player who declares an action meanwhile is told whose turn it is.
- The hero's turn ends once their action is spent, so any unused bonus action or movement is forfeited.
- Distance counts in an autonomous D&D fight with a map. Both sides start about 25 feet apart. A melee attack needs its target within 5 feet, or 10 with a reach weapon. An attack includes the movement to get there, so "I charge him" moves and strikes in one command, up to the hero's speed. A shot or throw may step into range or view the same way. Shots are free unless the GM has given the hero ammunition to count; a hero with none left to shoot or throw strikes in melee. A target farther off can only be run toward, which uses the action and doubles the movement.
- Enemies follow the same rules: each goes for its preferred target within reach this turn, or runs toward the one it wants most. A prone fighter stands up first, for half their movement. A grappled, restrained or frightened one stays put. Monsters all have a 5-foot reach, because the catalog records no other.
- Turning away from an opponent within 5 feet lets them strike once as a reaction, with a fist if they hold no melee weapon. A hero struck down on the way loses the attack and the rest of the turn. Disengage prevents it. Only where a move starts and ends is checked, not the squares it passes.
- If walls seal two fighters apart, distance is not enforced between them, so a fight can always finish. Fights without a map, and every assisted campaign, do not enforce distance.
- Followers standing with the party join when a fight starts, on its side, with the stat block their role gives them. The server plays their turns, enemies may target them, and a failed morale check makes them flee (never surrender), which ends their time with the party. One who falls recovers after the fight. They stay out of a duel between heroes, and one the party attacks fights against it.
- A hero who goes down in a fight their side wins comes round with 1 hit point, tended by the others.
- When a fight ends, rewards are claimed once and a defeated enemy NPC is dead or out cold (see Beaten, bound and spared).
- Enemies never strike a downed hero while another can be attacked. Beasts, undead and mindless creatures go for the nearest, then most recent, attacker; goblins and cunning humanoids for the hero most likely to fall, then the lowest AC; leaders and brutes for whoever has dealt the most damage. Autonomous enemies leave the fallen alone.
- A thinking enemy at a quarter of its hit points or less, whose side is outnumbered or has lost its leader, makes one server-rolled morale check (d20, 10 or more holds). On a failure it flees, or surrenders if it is the last one standing. A surrender ends the fight with the enemy alive; only defeated enemies pay rewards. Mindless creatures never break, and beasts only flee, and only with a way out.
- Free text works in combat. A ruling spends the hero's action. A surrender, parley or escape needs a successful check. A won act that takes the last opponent out of the fight ends it even when the ruling forgot to say so: they were captured, fled, left or joined the party, or the player's words asked a lone opponent to stop or give up and a Persuasion, Deception or Intimidation check was won. One of several leaves the fight while the others go on. Tying up somebody who is already prone, held or down to half their hit points makes them a captive.
- What the story did to a hero weighs on them in a fight. While poisoned, exhausted, frightened, blinded or nursing an injured arm, their attack rolls have disadvantage, which cancels against advantage as usual. A blinded hero is also struck with advantage, and an injured leg halves their movement from the start of their turn, rounded down to 5 feet. The conditions are read from the public facts at each roll, so a cure works at once. The ruling sees them, and the combat page lists them beside the fight's own conditions (`storyConditions`).
- A clever move against an opponent is a trick, and the ruling names it in `stunt`: whom it is aimed at, what it does, and whether the hero must be beside them. It is always rolled, and only a won roll lands it. Through the target's next turn, `trip` leaves it prone, `blind` blinded, `entangle` restrained and `frighten` frightened, and `disarm` leaves it with bare hands. `push` throws it back ten feet, or knocks it down when something is in the way. `hurt` deals damage the server rolls: 1d6, or 2d10 for something crushing if the check was hard or worse. That damage can win the fight.
- Violence against a person who is here starts a fight, whatever the dice say: the ruling names it as its `deed`, the server rolls it and adds the fight. The hero struck first and acts first, so on a won roll the trick or blow (`hurt` when none was named) lands at once. A roll that kills or captures somebody outright still does so without a fight.
- Violence in the middle of a fight against somebody present who is not in it draws them in on the enemies' side, with an initiative of their own and a token a few steps from the hero. A won trick lands on them. At most three people join a fight this way. A threat draws nobody in, and nobody joins a duel. A blow at somebody who fights beside the hero is refused. Every refusal tells the player why and keeps the action.
- Violence against another hero of the party, by an improvised act or by a plain "I attack Brenna", starts a duel with the attacker up first. It does so only if autopilot would play that hero for this player, as described for allied heroes above. A hero whom somebody else plays is never fought this way, and the player is told so. The server plays the attacked hero. A duel goes to the knock-out: a hero at 0 hit points is stable whatever the blow, and it ends as soon as one side has nobody standing. An hour later whoever fell wakes with 1 hit point. The attacked hero remembers it as a public fact, which also says how it ended.
- The hero steps to where the trick can be done, as for an attack: beside the target, or within 30 feet and in sight. If their movement does not reach, they run toward the opponent instead, which takes the whole turn and no roll, and the player is told. If running brings them no closer, or there is no weapon to knock away, the player is told and keeps the action. A check the ruling calls hard is rolled as medium, so that a trick is worth trying beside a plain attack, unless it would crush somebody or the opponent has 45 hit points or more. An opponent who has seen the same trick in this fight is harder to catch with it again.
- Except through such a trick, a ruling cannot hurt a fighting enemy, and it can never declare one dead.

## Known limits

- Facts, statuses, clocks and scheduled events have no timeline column, so a timeline fork does not rewind them. World effect commands and scene summaries do carry a timeline.
- A room cannot be detached once it has world effect commands, scheduled events, attempt rows or scene summaries.
- Campaign export leaves out world state.
- `VELVET_FALLBACK_MODEL` applies only to a Director beat started by autopilot whose planning dispatch went provably unprocessed (429, 503, bodyless 502, connection refused or DNS failure): a fresh beat claims the fallback model. Adventure planning, narration and scene summaries never use it.
- An autonomous turn uses about three model calls: planning (which also rules on attempts), narration (which also records new details) and, when triggered, a Director beat. Thinking up plans adds at most one call every five turns. Lower `maxBeatsPerTurn` to reduce cost. To keep planning short, item, quest, power, attribute and travel choices are listed only when the declaration touches them. A road is left out when the player names somewhere else. Outside a fight a harmful power is listed only when the player names the person it would hurt. If a needed one is left out, the declaration is ruled on instead.
- A journey that stops at a hazard waits for the player to continue it.

## Running the autonomy playtest

`npm run playtest:autonomy` plays a Quick Adventure on autopilot in an isolated temporary data directory and judges it with deterministic invariants. It is a tool for the owner, not a CI test.

- `npm run playtest:autonomy -- --dry-run --turns=8` uses a scripted provider. It makes no network call and reads no credential, so it checks the harness and the report only.
- `PROXY_API_KEY=... npm run playtest:autonomy -- --live --turns=30` uses your own model. `--live` is required; without it, or with both flags, the script exits before any call. The key comes from `PROXY_API_KEY` or the existing proxy key file, and it is never printed or written to the report. `PROXY_BASE_URL` and `PROXY_MODEL` select the endpoint and model.
- Caps stop the run at the next call or turn boundary: `--max-calls` (default 120), `--max-tokens` (800000), `--max-usd` (2, estimated), `--max-minutes` (30), and `--turns` (default 30, at most 200).
- Output is `PATH.md` and `PATH.json` (`--out=PATH`, default under the OS temp directory). They hold GM interventions per 100 turns, the share of declarations with a committed outcome, stated hold reasons, contradictions, invariant violations, the longest run with no state change, model calls and tokens per turn, latency percentiles, and the full transcript. `--keep-data` keeps the temporary database for inspection.

### Is it interesting?

Consistency, cost and speed do not say whether a game is worth playing, so the report also answers that, in two parts that are never blended into one score (`scripts/playtest-interest.ts`).

- **Counted from the records**, with no model: turns that changed something lasting, turns that only wrote down a fact, kinds of change used, how rolls went, places visited, five-word phrases reused from earlier turns, the most common ending, and the phrases heard most.
- **Marked by the model** (`--no-judge` turns it off): for each turn, yes or no to six questions. Did the reply dodge what the player tried? Did an earlier choice come back? Did the world act for itself? Was there something new and unexpected? Was there a specific thing to answer? Did it go over old ground?

The marks are checked before they count. Each needs a quote that is really in that turn, and a turn that refers back must name an earlier one. Three passes see the questions in different orders, the majority decides, and the report shows the range and the agreement beyond chance (Fleiss' kappa; below 0.40 is called unsteady). Empty decoy turns are mixed in, and one planted choice with an obvious payoff. A judge who finds interest in more than a tenth of the chances in the decoys, misses more than a third of the payoff, has more marks rejected than accepted, or completed only one pass is reported as not to be relied on.

Read these as a comparison between runs, not as a grade. The judge is the same model that wrote the game, 30 turns are a small sample, and no player has confirmed the marks. The method follows [CheckEval](https://arxiv.org/abs/2403.18771) (yes/no questions agree better than scales), a [study of judge reliability](https://arxiv.org/abs/2606.19544) (repeat, and check agreement against chance), [work on question order](https://arxiv.org/abs/2602.02219), and a [survey](https://arxiv.org/abs/2602.15851) that found model ratings useful for ranking systems but weak on single stories.

`--player=story` (or `--player=brawler`, who picks fights and uses tricks) replaces the script with the model playing one curious character who reads the replies. The fixed script changes personality every turn and cannot follow a story, so use it to test limits and the story player to judge interest. Calls for playing and marking count toward the caps but are reported apart from the game's own cost.

### What it checks

Declarations come from nine personas (quest-giver killer, plot ignorer, dreamer, sleuth, talker, prankster, daredevil, traveller, thief) in a fixed order. When a turn ends with a warning of danger, the next one is "Go ahead". The script approves only the autopilot allow-list of player-authorized confirmations and never approves a GM-authorized one, which it counts as a GM intervention. The invariants are: the turn ends `done`; no pending confirmation outside the allow-list; no active fight waiting on a non-player combatant; no narration naming an NPC recorded as dead; and seeded facts captured at setup still present. The planted facts are the bundled world's first facts, read at setup, not facts the script writes. The dead-NPC check is a name match, so it can miss a reference that uses a pronoun or title.
