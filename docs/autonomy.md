# Autonomy and the living world

This page describes the autonomy code on the `feat/autonomous-gm` line as of 2026-12-24. The autopilot driver is still being written on a parallel branch. Anything that belongs to it is marked as pending here, and the list at the end names the statements to re-check when it lands.

## Autonomy levels

Each campaign has one autonomy level. A campaign with no stored setting is `assisted`.

- **assisted** keeps the original behaviour. A free-form declaration that no advertised tool covers is held with a short reason.
- **autopilot** and **full** let the server rule on those free-form attempts. In this branch the two levels behave the same: the server only checks whether the level is anything other than `assisted`. Relaxed confirmations, combat settlement, defeat handling and background Director beats are pending.

Only the GM can change the level. The stored `maxBeatsPerTurn` (0 to 5, default 1) is saved but no server code reads it yet.

## What happens in a turn

The attempt lane runs only for a turn whose declaring actor is controlled by the player, with no active encounter, in a campaign that is not `assisted`.

1. **Attack declarations come first.** A declaration that names a valid target starts combat before planning, at every level. An attack the server refuses is held with a player-readable reason, unless the initiator is not authorized; then the turn continues unchanged.
2. **Exact tools are offered, minus raw dice.** The planner keeps the exact tools. The raw check and dice tools are withheld unless the declaration explicitly asks to roll.
3. **The planner answers.** Tool calls settle as they always have. If the planner returns no calls, the server tries the rest and commerce follow-ons first, because those are deterministic.
4. **The attempt is ruled.** If the turn is still held, the server makes one structured provider call that is forced to answer with a `submit_attempt_ruling` tool call. The call sees the declaration, the scene, the actor sheet, the player-safe world state and, labelled as private, the GM facts. The ruling is one of `conversation`, `automatic`, `check`, `impossible` or `clarify`, with a summary, a reason, an optional list of steps, a check shape and separate effect lists for success and failure.
5. **The ruling is saved before any dice are rolled.** A stored ruling is never asked for again, so a resumed turn continues from it.
6. **The server rolls.** Any model-supplied totals, DCs or modifiers are discarded. An `automatic` ruling uses the success list.
7. **The effects commit.** The matching effects and the result commit in one transaction. A repeated commit for the same turn replays the stored result.
8. **Narration.** The narration step receives the attempt receipt and the current world state. A `conversation` ruling commits nothing and falls through to ordinary conversation narration. An `impossible` or `clarify` ruling becomes a hold with its reason.
9. **Reconciliation.** After provider-written narration of an original turn, a background call may record up to four new minor details as public facts. It never supersedes an existing fact and never blocks or fails the turn.

If the ruling call fails, times out or returns something unusable, the turn keeps the old hold. The turn is never failed because of it.

## Effects and guardrails

A ruling may carry these effects:

- `fact.set` and `fact.retract` for facts about an NPC, location, item, route, faction, quest, actor or the campaign
- `entity.status` for NPCs, locations, routes and shops
- `npc.attitude` for affinity, trust and fear changes of up to 20 points
- `npc.move` to move an NPC to a location or out of the scene
- `item.take` and `item.gain` for carried mundane items
- `clock.create` and `clock.advance`
- `event.schedule` for a later consequence
- `time.advance` for elapsed world time
- `encounter.start` and `encounter.end` for combat

The guardrails are these:

- Every effect is checked against a strict schema. A list holds at most six effects. A scheduled event may carry at most three effects, none of which can take or gain items or start a fight.
- Each effect runs in its own savepoint. An invalid effect is rejected with a reason and the valid effects still apply.
- Identifiers are checked against the campaign. Summaries use public names, never IDs. A GM-visibility effect returns no summary, so players never see it in a receipt.
- In an attempt, NPC effects apply only to NPCs present in the scene, and attitude changes apply to the acting character.
- The model never supplies dice, totals or DCs.
- The attempt row moves from `ruled` to `committed` once and is never deleted. Reconciliation facts are always stored as minor and public.

## World facts, statuses, clocks and events

**Facts** have a subject, a predicate, a value, a visibility and a significance. Each subject and predicate has at most one active fact. Setting a fact supersedes the previous one, and retracting one supersedes it too. Rows are never deleted.

**Statuses** are kept per entity. An NPC can be `alive`, `dead`, `captured` or `fled`. A missing row means the first value of its kind. When an NPC stops being alive, it leaves every room where it was present, its bound shops close, and a major fate fact is written. The fact is public unless the NPC is hidden.

**Clocks** have 2 to 12 segments and advance by 1 to 3 at a time. Completing a clock writes a major fact named after it, with the clock's completion text. A clock with a minutes-per-segment setting also advances as world time passes.

**Scheduled events** wait a set number of minutes. When `time.advance` passes their due time, each fires once.

Only `time.advance` moves world time in this branch.

The player-facing projection holds at most 40 facts, 20 statuses, 8 clocks and 3 recent summaries, within 6,000 bytes. The player view never includes GM rows. Facts about the current location, the acting character and the NPCs present are ranked first.

## Party defeat

Party defeat is not handled yet. Combat marks a defeated combatant with the existing combat code. There is no fail-forward outcome and no hold that stops a dead character from acting. Both are pending.

## Director beats

The Director's existing beat route is `POST /api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/beat-commands`. Beats run when requested. Background beats after each autonomous turn, limited by `maxBeatsPerTurn`, are pending.

Scene summaries have a table and a read path, but nothing creates them yet.

## HTTP endpoints

- `GET /api/rpg/v1/campaigns/:campaignId/autonomy` returns the level, beats per turn and revision.
- `PUT /api/rpg/v1/campaigns/:campaignId/autonomy` takes `{ level, maxBeatsPerTurn, expectedRevision }`. A stale revision returns `409 RPG_AUTONOMY_STALE`.
- `GET /api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/world-state` returns the player-safe projection.
- `GET /api/rpg/v1/campaigns/:campaignId/commands/:commandId/receipt` returns a public receipt. For an attempt, it returns the summary, ruling, check and public effect summaries.

The full contract is in the [API reference](api.md).

## Autopilot driver (pending)

The autopilot driver is described in the wave-two design, not in this branch. It is meant to:

- relax confirmations for autopilot (only item loss or gift, quest abandonment, GM overrides and character progression still ask) and for full (only GM overrides still ask)
- settle enemy combat turns on the server and end combat when no combatant remains
- apply a fail-forward outcome after a party defeat
- run Director beats after an autonomous turn
- tick world time at the end of a turn
- write scene summaries every 12 completed turns

## Known limits

- Facts, statuses, clocks and scheduled events have no timeline column, so a timeline fork does not rewind them. World effect commands and scene summaries do carry a timeline.
- A room cannot be detached once it has world effect commands, scheduled events, attempt rows or scene summaries.
- Campaign export leaves out world state.
- `VELVET_FALLBACK_MODEL` is parsed, but no adventure or Director turn passes a fallback model, so it has no effect on turns.

## Statements to re-check when the autopilot driver lands

- The confirmation rules per level and whether the repository re-derives them from the stored level.
- Combat settlement, including the per-call cap and how enemies are linked to NPCs.
- Party defeat, the time skip and the restored hit points.
- Director beats, their limit and whether their output reaches the play page.
- World-time ticks at the end of a turn.
- Scene summary creation and its cadence.
- Whether a quick adventure starts at `autopilot`.
