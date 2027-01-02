# API Reference

All routes are under `/api`. JSON write requests use `Content-Type: application/json`.

This page specifies HTTP behavior. Internal module locations below are implementation references only and do not add to or modify any API contract.

Structured and normal HTTP responses include `X-Request-Id`. Intentionally preserved raw pre-router malformed/overlong responses for unknown, legacy, and compatibility paths may omit that header; their existing raw compatibility behavior is not promoted to the structured response contract. A caller may supply an ID using `X-Request-Id` when it is 1-128 characters containing only letters, digits, `.`, `_`, `:`, or `-`; invalid values are replaced. Existing roleplay response bodies are unchanged and do not include request metadata. Structured campaign problem `instance` strings use safe route templates rather than concrete campaign IDs or caller-controlled lookalike suffixes and never include queries. Production automatic request logs keep method and an available safe route template only; when routing context is unavailable, the concrete path is omitted.

## General

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Server health |
| `GET` | `/features` | Voice and image feature flags |
| `GET`, `PUT` | `/harness` | Read or update prompt harness settings |
| `GET`, `PUT` | `/provider` | Read public provider settings or update persisted settings |
| `POST` | `/provider/preflight` | Explicitly spend two bounded calls testing function tools and strict JSON Schema |
| `GET`, `PUT` | `/provider/system-one` | Read or update the optional, independent System One (Jev) typed-decision profile |
| `POST` | `/provider/system-one/preflight` | Explicitly spend at most two bounded System One calls testing connectivity and schema |
| `GET` | `/provider/system-one/decisions` | List recent System One decisions through the privacy projection |
| `GET` | `/provider/system-one/decisions/summary` | Summarize recent System One decisions by lane, band, fallback, shadow, latency, and tokens |
| `GET` | `/usage` | Read lifetime token totals, breakdowns, and estimated cost |
| `GET` | `/prompt-templates` | List every underlying prompt template, placeholders, defaults, and effective overrides |
| `PUT` | `/prompt-templates/:id` | Save a prompt override or reset with `{ "template": null }` |

`POST /provider/preflight` accepts exactly `{}` as JSON, rejects queries, and returns `no-store` `{ model, ok, dmPlayCompatible, campaignGenerationCompatible, capabilities }`. DM play requires usable schema-bound function tool calls; campaign generation requires strict JSON Schema response-format support. The capability names are `function-tools` and `strict-json-schema`; clients may still encounter the former legacy name `strict-function-tools` in old captured responses. Each capability is `supported`, permanently `unsupported`, or operationally `unavailable`, with only a safe permanence/code/status/retry-delay classification. The route is never called by a provider GET or page load and never returns credentials, response content, prompts, or provider error text.

`GET`/`PUT /provider/system-one` manage an independent System One (Jev) profile stored beside, but never merged with, the OpenAI-compatible provider row. The public projection is `{ id, providerType, enabled, laneModes, shadowAdventurePayload, baseUrl, model, hasApiKey, requestTimeoutSeconds, pricing, budget, confidencePolicy, confidenceCalibration, updatedAt }` and never returns the key. `laneModes` maps every lane (`director-selection`, `adventure-selection`, `narration-verification`, `memory-reranking`, `speaker-routing`, `guardrails`, `cost-router`) to `off`, `shadow`, or `active`: `off` makes no System One call for that lane, `shadow` calls and records the would-be decision without changing behavior, and `active` may change behavior only when the lane also carries a passing promotion record (`isLanePromoted`); an `active` lane without one still records and never acts, and `enabled: false` (or `FEATURE_SYSTEM_ONE` off) disables every lane. `shadowAdventurePayload` (`legacy` default or `shared-context`) selects only which payload the advisory adventure-selection shadow lane composes and records; the experimental `shared-context` variant never commits regardless of band, lane mode, or promotion, changes no provider planning request, and records its question/state versions in the decision's `selection.payloadEvidence`. `PUT` merges a supplied partial `laneModes` map, ignores invalid values, and no longer accepts `shadow`; a legacy persisted `shadow` boolean migrates on read (`true` to every lane `shadow`, `false` to every lane `active`), and a missing or malformed value defaults every lane to `shadow`. `confidenceCalibration.<lane>` is a monotonic Platt map `{ a, b }` (`{ a: 1, b: 0 }` is the identity) applied to the confidence a lane records; it never changes which band a decision lands in. The base URL must be HTTPS or loopback HTTP, and the credential is sent only to the exact allowlisted host `api.typesafe.ai` or loopback. `POST /provider/system-one/preflight` accepts exactly `{}`, rejects queries, and returns `no-store` `{ enabled, configured, model, ok, latencyMs, requestId }` or a safe `{ ok: false, failure }` classification, never provider text.

The read-only `GET /provider/system-one/decisions` and `GET /provider/system-one/decisions/summary` responses are `no-store`; the decision list exposes only `decisionId`, `lane`, `campaignId`, `sessionId`, `turnId`, `provider`, `model`, `confidencePolicyVersion`, `requestDigest`, `questionsDigest`, `stateDigest`, `confidenceBand`, `fallbackUsed`, `shadow`, `latencyMs`, and `createdAt` and never the raw `state`, `questions`, `answers`, `request`, `selection`, or `usage` payloads, and the list accepts only the `limit` query (default 50, clamped to 200 with a 400 for a non-numeric or below-one limit).

`GET /usage` combines the legacy usage ledger with immutable token-bearing adventure provider outcomes. Adventure planning and narration are grouped as `adventure_planning` and `adventure_narration`; terminal calls include provider usage when valid and conservative reserved estimates otherwise. Durable settlement identity prevents resume, recovery, and process restart from counting one call twice.

`GET /rpg/v1/features` exposes the M0 RPG boundary as `{ campaign, mechanics, combat, studio, remoteAuthentication, systemOne }`. Every flag defaults to `false` and is enabled only by the exact value `true` in `FEATURE_RPG_CAMPAIGN`, `FEATURE_RPG_MECHANICS`, `FEATURE_RPG_COMBAT`, `FEATURE_RPG_STUDIO`, `FEATURE_REMOTE_AUTHENTICATION`, or `FEATURE_SYSTEM_ONE`. These are rollout controls, not authorization. The `systemOne` flag gates optional System One decision lanes only; every lane remains disabled by default and falls back to deterministic behavior, and no lane mutates campaign state.

Development databases use one current schema and are kept, not deleted, when the schema changes: the version stamped in `PRAGMA user_version` selects forward-only [migrations](migrations.md), and narrowly recognized exact predecessor upgrades bring unstamped stores onto the baseline. Each upgrade validates before commit and rolls back on failure; every other unknown or partially upgraded schema is rejected without repair. [Operations](operations.md#data-directory-and-current-schema) owns the exact persistence boundary. The trusted-local RPG surface has 200 counted explicit method/path operations. The inventory below includes all 201 explicit non-HEAD registrations and classifies `GET /api/rpg/v1/features` separately as discovery. The published count excludes that one discovery row and every Fastify-generated `HEAD` alias. A path registered for multiple methods counts once per method. Runtime Fastify registration is the executable authority; this table is the sole checked documentation inventory.

Campaign administration and transfer require the campaign feature. Mechanics, actor, world, NPC, faction, quest, story, campaign-play, adventure-turn, and most generation routes require campaign plus mechanics. Encounter, combat, reviewed campaign-content generation, and generated foundation/planning/material routes require campaign plus mechanics plus combat. Scene-image routes require the campaign feature and additionally refuse generation unless the installation-level `VELVET_SCENE_IMAGES_ENABLED` opt-in is the exact string `true`. Feature flags remain rollout controls, not permissions. There is no general live exact-candidate generation/selection HTTP or client selection surface. The manual actor travel route and the narrow internal provider-selected travel and quest bridges are separate; no other candidate bridge should be inferred.

## Autonomy and living world state

These routes require the campaign and mechanics features, reject queries and return `no-store`. `GET /rpg/v1/campaigns/:campaignId/autonomy` returns `{ campaignId, level, maxBeatsPerTurn, revision, updatedAt }`; a campaign that never set it reports `assisted`, `1`, revision `0` and `updatedAt: null`. `PUT` accepts exactly `{ level, maxBeatsPerTurn, expectedRevision }` (`level` is `assisted`, `autopilot` or `full`; `maxBeatsPerTurn` is 0 to 5), requires owner or GM authority and answers `409 RPG_AUTONOMY_STALE` on a stale revision. `GET /rpg/v1/campaigns/:campaignId/rooms/:sessionId/world-state` returns the player-safe projection `{ facts, statuses, clocks, recentSummaries }` using public names only; GM-visibility rows are never included, and the response is bounded to 40 facts and 6,000 bytes. `GET /rpg/v1/campaigns/:campaignId/rooms/:sessionId/story-so-far` returns `{ story }`, a player-safe recap `{ lastPlayedAt, chapters, latest, heroes, companions, clocks }`, or `null` in an assisted campaign and before the first completed turn. `GET /rpg/v1/campaigns/:campaignId/rooms/:sessionId/replay` returns the story for the closing page and the saved replay (`storyReplaySchema`): `{ title, heroes, places, maps, turns, cut, aims }`, where each turn has what was said and told, its roll and changes, the hour, every hero's place and health after it, and how a fight stood. It reads as the signed-in principal, holds the turns that principal may read in the transcript, at most the latest 500 (`cut` says that older ones were left out), names no hidden person or place, and shows only the squares of a battle map that the viewer's heroes have seen. Whoever has no hero in the room and does not run the game gets `404`. It writes nothing. `GET /rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/table-view` returns everything the play screen shows beside the story for one hero, `{ scene, time, here, followers, party, aims, clocks, wanted, fight, ideas, at }`. It reads as the signed-in principal, who must be a member and control that hero or be owner or GM; otherwise the answer is `404`. It writes nothing, names no hidden person or place, and in an assisted campaign leaves the parts it does not track empty. Turns in the adventure transcript carry `changes`, `changeKinds` and `roll`. `GET /rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/play-sheet` returns the sheet a hero is played from (`playSheetSchema`): who they are, health, armour, initiative, speed, abilities, all skills with their full bonus, weapons, magic, features, resources, things, conditions, money, aims, ties and what is known of them. Each entry has a `pick`, whose `reference` goes into the `sheetReferences` of a turn, and `can`, the intents that make sense now. It reads as the signed-in principal, who must control that hero or be owner or GM; otherwise the answer is `404`. It writes nothing. `sheetReferences` also accepts `{ section: "people", key: <public name> }` for somebody the hero can see, any skill by its id, keepsakes, conditions, money, aims and ties; an unknown or hidden one is refused with `409`, like any entry that is gone.

## RPG operation inventory

<!-- rpg-operation-inventory:start -->
| Method | Route | Inventory class |
| --- | --- | --- |
| `GET` | `/api/rpg/v1/features` | discovery |
| `DELETE` | `/api/rpg/v1/campaigns/:campaignId/administration` | operation |
| `DELETE` | `/api/rpg/v1/campaigns/:campaignId/memberships/:principalId` | operation |
| `DELETE` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId` | operation |
| `GET` | `/api/rpg/v1/actors/:actorId/effects` | operation |
| `GET` | `/api/rpg/v1/actors/:actorId/gameplay-sheet` | operation |
| `GET` | `/api/rpg/v1/actors/:actorId/powers` | operation |
| `GET` | `/api/rpg/v1/adventure-turns/transcript` | operation |
| `GET` | `/api/rpg/v1/adventure-turns/:turnId` | operation |
| `GET` | `/api/rpg/v1/adventure-turns/reconcile-initial` | operation |
| `GET` | `/api/rpg/v1/campaign-content-drafts/:draftId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/activation-readiness` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/starting-location` | operation |
| `GET` | `/api/rpg/v1/campaigns` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/inventory` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/resources` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/wallet` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/attunements` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/administration` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/administration-integrations` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/character-drafts` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/character-drafts/:draftId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/presets` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/characters` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/progression` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/sheet` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/workspace` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/characters/creation-options` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/checkpoints` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/combats/:combatId/command-results/:idempotencyKey` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/combats/:combatId/rewards/:rewardBundleId/claim-results/:claimIdentity` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/commands/:commandId/receipt` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/content` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/content-packs/:packId/versions/:packVersion` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/dice-rolls` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/encounters` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/encounter-setup-candidates` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/events` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/export` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/factions` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/generated-foundation` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/generated-planning` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/memberships` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/npcs` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/npcs/:npcId/companion-administration` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/npcs/:npcId/shop` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/published-materials` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/quests` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/recaps` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/play-bootstrap` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/present-cast` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/ready-check` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/tactical-maps/:mode/actors/:actorId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/scene-images/assets/:assetId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/scene-images/gallery` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/scene-images/jobs/:jobId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/scene-images/settings` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/shops/:shopId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/story` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/timelines` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/world` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId/power-actions` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId/power-actions/results/:idempotencyKey` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId/consumable-actions` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId/consumable-actions/results/:idempotencyKey` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId/log` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId/rewards` | operation |
| `GET` | `/api/rpg/v1/combats/:combatId/turn-clock` | operation |
| `GET` | `/api/rpg/v1/content-packs` | operation |
| `GET` | `/api/rpg/v1/content-packs/:packId/versions/:packVersion` | operation |
| `GET` | `/api/rpg/v1/generation-drafts/:draftId` | operation |
| `PATCH` | `/api/rpg/v1/campaigns/:campaignId` | operation |
| `PATCH` | `/api/rpg/v1/campaigns/:campaignId/administration` | operation |
| `PATCH` | `/api/rpg/v1/campaigns/:campaignId/character-drafts/:draftId` | operation |
| `PATCH` | `/api/rpg/v1/campaigns/:campaignId/memberships/:principalId` | operation |
| `POST` | `/api/rpg/v1/actors/:actorId/check-commands` | operation |
| `POST` | `/api/rpg/v1/actors/:actorId/effect-commands` | operation |
| `POST` | `/api/rpg/v1/actors/:actorId/placement-commands` | operation |
| `POST` | `/api/rpg/v1/actors/:actorId/power-commands` | operation |
| `POST` | `/api/rpg/v1/actors/:actorId/spell-commands` | operation |
| `POST` | `/api/rpg/v1/actors/:actorId/travel-commands` | operation |
| `POST` | `/api/rpg/v1/adventure-turns/:turnId/confirm` | operation |
| `POST` | `/api/rpg/v1/adventure-turns/stream` | operation |
| `POST` | `/api/rpg/v1/campaign-content-drafts` | operation |
| `POST` | `/api/rpg/v1/campaign-content-drafts/reconcile` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/activation-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/starting-location-commands` | operation |
| `POST` | `/api/rpg/v1/campaign-content-drafts/:draftId/apply` | operation |
| `POST` | `/api/rpg/v1/campaign-imports` | operation |
| `POST` | `/api/rpg/v1/campaign-imports/:importId/apply` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/buy-policy-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/ruleset-selection-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/safety-action-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/session-zero-safety-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/vendor-association-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/economy-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/vendor-sale-quotes` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/inventory-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/resource-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/rest-commands` | operation |
| `POST` | `/api/rpg/v1/actors/:actorId/camp-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/character-drafts` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/assistant-messages` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/finalize` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/preview` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/reroll` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/characters` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/progression/apply` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/progression/preview` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/xp-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/checkpoint-restores` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/checkpoints` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/dice-rolls` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/encounter-plans` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/encounter-reward-previews` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/npc-selections` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/actors/:actorId/attunements` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/encounters` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/factions` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/material-publications` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/memberships` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/npcs` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/npcs/:npcId/companion-administration/commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/quests` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/recaps` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/region-packs` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/npcs/:npcId/presence-commands` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/autonomy` | operation |
| `PUT` | `/api/rpg/v1/campaigns/:campaignId/autonomy` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/play-sheet` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/table-view` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/replay` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/story-so-far` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/world-state` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/participant-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/ready-check/commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/tactical-maps` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/tactical-maps/:mode/move-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/tactical-maps/:mode/previews` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/scene-images/generate` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/scene-images/select` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/storylines` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/timeline-forks` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/action-commands` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/enemy-turn-commands` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/power-actions/commands` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/consumable-actions/commands` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/end-commands` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/rewards/:rewardBundleId/claim-commands` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/handoff-commands` | operation |
| `POST` | `/api/rpg/v1/combats/:combatId/skip-turn-commands` | operation |
| `POST` | `/api/rpg/v1/content-packs` | operation |
| `POST` | `/api/rpg/v1/content-packs/validate` | operation |
| `POST` | `/api/rpg/v1/encounters/:encounterId/cancel-commands` | operation |
| `POST` | `/api/rpg/v1/encounters/:encounterId/start-commands` | operation |
| `POST` | `/api/rpg/v1/factions/:factionId/reputation-commands` | operation |
| `POST` | `/api/rpg/v1/factions/:factionId/reaction-commands` | operation |
| `POST` | `/api/rpg/v1/factions/:factionId/relation-commands` | operation |
| `POST` | `/api/rpg/v1/factions/:factionId/actor-membership-commands` | operation |
| `POST` | `/api/rpg/v1/factions/:factionId/npc-membership-commands` | operation |
| `POST` | `/api/rpg/v1/generation-drafts` | operation |
| `POST` | `/api/rpg/v1/generation-drafts/:draftId/apply` | operation |
| `POST` | `/api/rpg/v1/npcs/:npcId/relationship-commands` | operation |
| `POST` | `/api/rpg/v1/quests/:questId/commands` | operation |
| `POST` | `/api/rpg/v1/storylines/:storylineId/commands` | operation |
| `PUT` | `/api/rpg/v1/campaigns/:campaignId/content` | operation |
| `PUT` | `/api/rpg/v1/campaigns/:campaignId/mechanics-starter-setup` | operation |
| `PUT` | `/api/rpg/v1/campaigns/:campaignId/rooms` | operation |
| `PUT` | `/api/rpg/v1/campaigns/:campaignId/scene-images/settings` | operation |
| `PUT` | `/api/rpg/v1/campaigns/:campaignId/starter-setup` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/dm` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/dm/mode-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/dm/scene-binding-commands` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/preparation-readiness` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId/proposal` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/context-inspection/:lane/:dispatchId` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/context-inspection/references/:sourceKind/:sourceId` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/beat-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId/decision-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId/resume-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/startup-commands` | operation |
| `POST` | `/api/rpg/v1/quick-adventures` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-travel-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-npc-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-lore-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-encounter-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-shop-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-faction-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-quest-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/freeform-rumor-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/invites` | operation |
| `POST` | `/api/rpg/v1/invites/redeem` | operation |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/seats` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/seat-commands` | operation |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/actors/:actorId/typing` | operation |
<!-- rpg-operation-inventory:end -->

### Who is asking

A request with a valid signed `velvet_session` cookie acts as the person it names. Without one it acts as `local-owner`,
or gets 401 `RPG_AUTHENTICATION_REQUIRED` where `VELVET_AUTH_MODE=remote`. Every route behind the play screen works this
way, and the repositories decide what each principal may see and do. Where a section below says "fixed `local-owner`" of
one of those routes, read "the principal of the request". The tools for making a world still act as the fixed owner for
everybody: `server/test/play-routes-principal.test.ts` holds the exact list, and is why this is not a security boundary.

### Joining a room

`GET …/rooms/:sessionId/seats` tells a member what they can play: `{ choosing, heroes, room, fighting, invites }`.
`choosing` is true only for a player without a hero in this room; `heroes` then lists those nobody plays, which are the
owner's or a GM's heroes that never had a turn here, less the one that person keeps for themselves. `POST …/seat-commands`
takes `{ actorId }`, one of those, or `{ campaignCharacterId }`, a finished hero the player made. It never takes a hero
from a player, gives nobody a second one, and answers 409 `RPG_SEAT_TAKEN` during a fight or when somebody was faster.

`POST …/actors/:actorId/typing` has no body and answers 204. Only the hero's own player may send it, at most 40 times a
minute; it is kept in memory for 6 seconds and shows as `typing` in the table views of the others.

An invite link needs `VELVET_SESSION_SECRET`. Without it, making or redeeming one answers 409 `RPG_INVITES_NOT_SET_UP`
and uses nothing up. Redeeming accepts an optional `name`, which the others see.

### Quick adventures

`POST /api/rpg/v1/quick-adventures` builds the bundled, provider-free
Sintermark starter world into the owner's database as a brand-new campaign.
It requires the campaign, mechanics, and combat features, uses the fixed
literal `local-owner`, sets `private, no-store`, rejects query parameters and
non-JSON media types, and accepts only a strict JSON body of
`{ idempotencyKey }` using the shared idempotency-key format. A successful
build returns `201` with `{ campaignId, campaignName, sessionId, actorId,
replayed: false }`, where `sessionId` is the active play room and `actorId` is
a party actor the owner controls. A known key returns `200` with the earlier
success and `replayed: true` without building again. Replay is in-process only:
a restart forgets keys, so re-sending a key then builds a new campaign. A
request for the same key while its build is running awaits that build and
returns it as a `200` replay; a different key while any build is running gets
`409 RPG_QUICK_ADVENTURE_IN_PROGRESS`. Failures are not cached. A query string,
non-JSON media type, or an invalid body returns `400 RPG_INVALID_REQUEST`; a
disabled feature flag returns `404 RPG_ROUTE_NOT_FOUND`; a build failure returns
`500 RPG_QUICK_ADVENTURE_FAILED` with the step-named message as `detail`.

The build runs in a worker thread with its own database connection, so the
server keeps answering other requests while the starter world is installed.

### Scene images

The seven scene-image operations under
`/api/rpg/v1/campaigns/:campaignId/scene-images` require the campaign feature,
use the fixed literal `local-owner`, and set `no-store` (`private, no-store`
plus `x-content-type-options: nosniff` on the byte route). All writes require
JSON, unexpected query parameters are rejected, and no implicit HEAD exists.
The sidecar service owns campaign membership and owner/GM authorization; a
player projection exposes only the illustration selected for that room.
`GET .../gallery` requires exactly `sessionId`; `GET .../assets/:assetId`
accepts an optional `sessionId` and then serves only an asset selected for that
exact session. Generation is refused with `422 RPG_SCENE_IMAGE_DISABLED` while
the installation-level `VELVET_SCENE_IMAGES_ENABLED` opt-in is not the exact
string `true`; sidecar refusals map to `422 RPG_SCENE_IMAGE_DISABLED`,
`409 RPG_SCENE_IMAGE_MANUAL`, `409 RPG_SCENE_IMAGE_SESSION_LIMIT`, and
`409 RPG_SCENE_IMAGE_COOLDOWN`. Automatic-mode generation is a best-effort
post-narration side lane: it is fire-and-forget, can never alter or delay an
adventure turn, and obeys the campaign's automatic limit and cooldown.

### Campaign director

These twelve registered operations require campaign plus mechanics features and use
fixed trusted-local `local-owner`, not identity headers. Every route rejects query
parameters and sets `private, no-store`; GETs have no implicit HEAD and reject bodies.
Writes require strict JSON. Paths below include `/api`.

| Method | Route | Request and result |
| --- | --- | --- |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/dm` | No body; returns `{ campaignId, mode, revision }`. Default mode is `human`, revision zero. |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/dm/mode-commands` | `{ mode: "human"|"ai", expectedRevision, idempotencyKey }`; owner/GM only, returns control; no provider dispatch. |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/dm/scene-binding-commands` | `{ nodeId, evidence: { kind: "check-turn"|"quest-objective"|"encounter", targetId }, expectedStoryRevision, idempotencyKey }`; owner/GM-only, provider-free semantic evidence binding; returns the accepted request, not a completion receipt. |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm` | No body; returns `{ control, runs }`, at most 50 public run projections. |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/preparation-readiness` | Owner/GM-only read-only preparation diagnostics. Returns versioned activation parity, bounded deterministic issues, inspected/omitted coverage, and finite manual-review limitations; private `no-store`, provider-free, and never a solvability claim. |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId` | No body; returns the public run for read-only recovery. |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId/proposal` | No body; owner/GM-only `{ run, proposal }`, where proposal is null or `{ candidateId, digest, action, label }`. |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/context-inspection/:lane/:dispatchId` | Owner/GM-only inspection of one exact persisted dispatch; returns only the strict bounded safe projection, never replays recall or provider work. |
| `GET` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/context-inspection/references/:sourceKind/:sourceId` | Owner/GM-only bounded references for one exact adventure turn or director run; deterministic order, no latest-dispatch inference. |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/beat-commands` | `{ intent: "open"|"continue", expectedModeRevision, idempotencyKey, evidenceTurnId? }`; returns public run after bounded orchestration. |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId/decision-commands` | `{ decision: "approved"|"rejected", expectedRevision, idempotencyKey }`; owner/GM review of the exact proposal; returns public run. |
| `POST` | `/api/rpg/v1/campaigns/:campaignId/rooms/:sessionId/dm/runs/:runId/resume-commands` | Exactly `{}`; explicitly resumes the existing run, never creates a replacement identity; returns public run. |

Public runs contain `runId`, `campaignId`, `sessionId`, `intent`, `mode`,
`modeRevision`, `revision`, `state`, nullable `narration`, at most one safe
`{ action, summary }` receipt, `blockers`, and `createdAt`. States are `planning`,
`awaiting-approval`, `completed`, `blocked`, `cancelled`, and `unknown`. Private
context, candidates, provider prose, and proposal digests are not public history.
The supported action vocabulary is `encounter-materialize`, `encounter-start`,
`enemy-turn`, `encounter-complete`, `reveal-node`, `resolve-node`, and `reveal-clue`.
Only advertised, fresh, legal candidates execute; the model may select null to hold.
Prepared descriptions alone do not prove scene completion or award rewards.

AI `resolve-node` requires fresh committed evidence after the node's latest update
and an exact GM-authored node/source binding. The binding target must exist in the
same campaign; current story revision and exact idempotency identity are checked.
Binding does not manufacture success, mutate node status, or authorize arbitrary
successful checks/objectives/encounters to resolve unrelated scenes. Without that
relationship the director blocks AI resolution with
`scene-resolution-requires-gm-binding-or-human-adjudication`; human mode can offer
an explicit adjudication proposal instead. GM-only generated nodes/clues produce
`story-public-rendering-required`: author a separate reviewed public-safe rendering,
not a prompt asking the narrator to redact private preparation. The GM Director
drawer offers reviewed scene/objective/encounter binding choices; exact check-turn
bindings remain available through the API. Binding does not convert private material
into public content.

Human mode requires owner/GM suggestion requests and exact approval. Persisted AI
delegation permits eligible players to request a beat under the same server rules.
Takeover revokes future delegation, not committed mechanics or an in-flight charge.
Each beat uses the existing configured provider for up to three private planning
rounds and one isolated public narration phase, each with a 120-second deadline
and bounded aggregate tokens/cost. Narrow pre-dispatch rejection retries may add
transport attempts; timeouts, 429 and 5xx are not automatically retried. See
[Director failure handling](ai-dungeon-master.md#provider-and-mutation-failures).
Approval may dispatch narration but does not replan. Narration failure preserves
committed effects and uses safe fallback.

GETs and mode changes are provider-free. Reconcile history and the saved run before
explicit recovery; preserve exact request keys after ambiguous responses. Unknown
outcomes must not be replaced with a new paid request. Loading/focus/polling never
POST, and opening never submits a fake adventure declaration. Success is 200;
malformed requests are 400, wrong media 415, unavailable/denied DM resources
`404 RPG_DM_NOT_FOUND`, conflicts `409 RPG_DM_CONFLICT`, and unexpected failures
redacted `500 RPG_INTERNAL_ERROR`. Disabled features return `404 RPG_ROUTE_NOT_FOUND`.
See [director controls and limitations](ai-dungeon-master.md).

### Campaign preparation and generation recovery

Starting-location and room-activation routes require campaign plus mechanics flags, use fixed `local-owner`, reject query parameters, require JSON for writes, and return `private, no-store`. Their GETs disable implicit HEAD and reject request bodies. Successful reads and writes return 200 with strict shared-contract validation.

- `GET /rpg/v1/campaigns/:campaignId/starting-location` reads the authoritative designation. `POST /rpg/v1/campaigns/:campaignId/starting-location-commands` accepts `campaignStartingLocationDesignationRequestSchema` with the public location, expected revision, and idempotency key. Missing/denied state is 404; stale/conflicting state is 409. Unexpected 500 outcomes require GET reconciliation without automatic retry.
- `GET /rpg/v1/campaigns/:campaignId/rooms/:sessionId/activation-readiness` reads readiness and activation state. `POST /rpg/v1/campaigns/:campaignId/rooms/:sessionId/activation-commands` accepts `campaignRoomActivationRequestSchema` and returns readiness plus a receipt bound to the submitted revision/key. Missing state is 404 and conflicts are 409. Read readiness on conflict; an unknown 500 outcome must be reconciled using the identical activation request, not a new request identity.
- `POST /rpg/v1/campaigns/:campaignId/region-packs` accepts `campaignRegionPackRequestSchema` and creates a whole opening/quest area in one generation attempt and one atomic apply. It fixes the internal sections to outline, locations, factions, NPCs, quests, clues, and story, adding encounters when `linked.encounters` is true; rejects query parameters and non-JSON bodies; and requires the same campaign/mechanics/combat gates as campaign-content generation. The server validates public directed reachability from a self-anchored start (or an accepted `anchorLocationKey` once a starting location is already designated) to every new location, and validates location references before staging. Return travel needs explicit reverse routes. The 201 response carries the applied draft projection, applied artifact keys, the content receipt, and the designated start location. An exact replay converges on the existing draft without another generation. See [Campaign generation](campaign-generation.md#region-packs), including its provider output-format fallback.
- `POST /rpg/v1/campaign-content-drafts/reconcile` is a provider-free recovery read transported as POST with `campaignContentGenerationRequestSchema`. It retains the generation lane's campaign/mechanics/combat gates and `no-store`, verifies campaign authority, and looks up the exact logical request digest and idempotency key without starting another generation attempt. The 200 response carries `campaignId`, `idempotencyKey`, `state`, `attempt`, and nullable `draftId`; states include `not-found` and `outcome-uncertain` as well as stored call states. It neither applies content nor authorizes an automatic paid retry. See [Campaign generation](campaign-generation.md) and [Hydration CLI](hydration-cli.md).

### Tactical maps (4 operations)

All four operations require campaign and mechanics features, use fixed trusted-local `local-owner`, reject unknown fields and raw queries, and return `Cache-Control: private, no-store`. The GET has no implicit HEAD alias. Campaign IDs, modes, actor IDs, token IDs, preview IDs, revisions, and idempotency keys are strict. Session IDs retain the campaign-play opaque room contract.

`POST /campaigns/:campaignId/rooms/:sessionId/tactical-maps` is owner/GM-only deterministic generation. Its body fixes mode, nullable exact encounter binding, generator kind, exact seed, dimensions, initial token/actor/combatant bindings, and idempotency key. Combat requires an active exact encounter; exploration forbids one. Persisted generator output is hash-verified on every read. Exactly one map is active per room/mode, while replaced maps remain retained.

`GET /campaigns/:campaignId/rooms/:sessionId/tactical-maps/:mode/actors/:actorId` returns the role-safe snapshot for one controlled token: campaign/session/encounter/mode bindings, map and token revisions, movement policy/budget, and `TacticalMapProjection`. Unexplored cells are omitted, explored non-visible cells are opaque `unknown`, hidden tokens are omitted unless explicitly GM-revealed, and tile rule/topology fields never occur in the projection.

`POST .../:mode/previews` is a non-mutating authoritative preview with actor, destination, and exact map/token revisions. It persists and returns a preview ID, path cost, server path, and reachable overlay. `POST .../:mode/move-commands` requires that exact preview, destination, revisions, and a new idempotency key. It atomically moves one token, advances token revisions, persists exploration and combat movement usage, and returns a receipt plus fresh projection. Stale and illegal state are typed 409s. Unexpected write outcomes are ambiguous: GET refresh only, never automatic POST retry, and a fresh preview is required.

### Destination journeys through adventure declarations

The existing adventure-turn stream accepts an explicit `Travel to <known location>`
or `I move to <known location>` declaration. The server resolves and settles a
legal multi-hop directed journey before provider planning. `Continue journey`
or a repeated destination in a new turn resumes an interrupted journey. The
command-receipt GET can return a strict `kind: "journey"` receipt with `status`,
`origin`, `destination`, `currentLocation`, `legs`, `elapsedMinutes`, nullable
`interruption: { kind, summary }`, revisions and `occurredAt`. Names and public
results cross this boundary; graph IDs, event profiles and RNG draws do not.
World GET omits closed connections. The manual party travel endpoint continues
to accept its exact outgoing connection intent. Details and pacing are in
[Destination travel and interruptions](travel-journeys.md).

**Historical Slice 98 checkpoint:** exactly 98 M0 slices were complete at v14r1 and exactly 13 campaign HTTP operations. Slice 98 was documentation-only closeout and added no feature, code, test, contract, route, operation, schema, migration, dependency, backup, or commit. Its gate passed typecheck, build, 1,993 unit tests plus 1 skip, and 1 deterministic E2E; live E2E was not run. This preserved ledger describes that checkpoint, not current persistence.

When `FEATURE_RPG_CAMPAIGN=true`, `GET /rpg/v1/campaigns` returns the strict shape `{ "campaigns": CampaignAccess[] }` in repository order. It accepts no query parameters; supplied parameters receive structured `RPG_INVALID_REQUEST`. Repository authorization first requires valid principal/campaign parents and a canonical recognized-role membership; a purported owner must also match `campaign.owner_principal_id`. Once authorized, every role requires exactly one strict owner membership matching that pointer and an intact owner-principal parent. Missing, duplicate, mismatched, malformed, or orphaned owner state fails loudly for authorized owner/GM/player/observer callers. Stale purported owners, missing authorization parents, and outsiders remain non-disclosing. Repository exceptions, repository-open failures, and response-schema failures return a redacted structured `RPG_INTERNAL_ERROR` 500 with the request ID. A failed repository initialization is cached and is not retried until a new server/plugin instance is constructed.

`POST /rpg/v1/campaigns` accepts the strict JSON body `{ "name": string }`, using the shared trimmed 1-200 character campaign-name rule, and returns `201` with exactly `{ "campaign": Campaign }`. It emits no `Location` header and accepts no query parameters. The media type must be exactly `application/json`, optionally with a `charset` parameter. Missing or other media types receive structured `RPG_UNSUPPORTED_MEDIA_TYPE` 415; malformed, empty, and schema-invalid bodies receive stable structured `RPG_INVALID_REQUEST` 400 responses. Only a mismatch against a complete, valid application-owner relation is a redacted 403; missing, malformed, or orphaned owner invariant state remains a redacted generic 500 without dependency use or writes. A generated campaign/timeline ID collision is a redacted 409. Dependency, SQL, projection/output, ordinary, and lookalike errors also remain redacted generic 500s. There are no retries or idempotency guarantees: if a client loses the POST response, whether the campaign committed is ambiguous, so it must inspect the authoritative list rather than automatically retrying the POST.

`GET /rpg/v1/campaigns/:campaignId` accepts one strict 1-128 character resource ID and no query parameters. Every success and scoped problem carries `Cache-Control: no-store`, including feature-denied and normalized malformed/overlong exact targets; the client likewise requests this authoritative projection with `cache: "no-store"`. Missing, denied, stale-owner, ordinary invalid, overlong, and invalid-percent campaign paths all return the same request-correlated `RPG_CAMPAIGN_NOT_FOUND` 404 problem when enabled, including `X-Request-Id`. Success returns exactly `{ "campaign": { "id", "name", "actorRole", "createdAt", "updatedAt", "content" } }`; `content` is either `{ "status": "unconfigured" }` or `{ "status": "configured", "rulesProfileId", "contentPacks": [{ "packId", "packVersion" }] }`. Pack identifiers are deterministic and exact, configured state requires a complete selected-profile/sealed-compatible-pack graph, duplicate pack IDs reject, and `updatedAt` cannot precede `createdAt`. The response never contains `ownerPrincipalId` or `activeTimelineId`.


The GET authorization CTE additionally requires the campaign owner ID, sole owner-membership ID, and owner-parent ID to each be SQLite text, binary-equal, NUL-free strict 1–128-character resource IDs before any presentation CTE. Whitespace and every character outside letters, digits, `.`, `_`, `:`, and `-` are rejected; strict JS validation remains after authorization.

`PUT /rpg/v1/campaigns/:campaignId/rooms` accepts exact JSON `{ "sessionId": string }`; the session ID is opaque, untrimmed, and not resource-ID validated. Success is `200 { "attachment": { "sessionId", "attachedAt" } }` with exact request/path binding and no `Location`. Under one `BEGIN IMMEDIATE`, exact pointer/`owner_role`/sole-owner-membership/principal authority for the requested campaign is established first, then the attachment relation is inspected before the target session graph. Any attachment whose raw campaign differs returns the same generic typed 409 without validating or disclosing foreign campaign/session lifecycle, participant, ancestry, timestamp, or other corruption. A same-requested-campaign attachment is strictly parsed and its complete session graph validated before idempotent return; an unattached room's complete running eligibility is validated before insertion. Attributable orphan/malformed attachment or graph state remains an untyped neutral 500. Same-campaign idempotency preserves the original timestamp and consumes no clock after a later valid stop. Missing/denied campaign and genuinely absent unattached room are typed 404s; foreign attachment or complete canonical stopped-new-attachment is typed 409. SQL, malformed output, and other unexpected errors are likewise commit-ambiguous 500s requiring authoritative room GET reconciliation and never automatic PUT retry. Query, media, malformed-body, feature, method-normalization, cache, problem, and operation logs never reflect the body/session ID; HEAD and methods other than GET/PUT are absent and every scoped RPG miss/unsupported method carries `Cache-Control: no-store`.

`PATCH /rpg/v1/campaigns/:campaignId` is the owner-only stale-safe rename boundary. It accepts exactly `{ "name": string, "expectedUpdatedAt": UtcIsoTimestamp }`, requires exact JSON (optionally one `charset` parameter), accepts no query parameters, and returns exactly `{ "campaign": { "id", "name", "updatedAt" } }`. IDs are strict resource IDs and timestamps are canonical millisecond UTC values; successful `updatedAt` is strictly greater than `expectedUpdatedAt`, never equal. Missing and denied campaigns share `RPG_CAMPAIGN_NOT_FOUND` 404; stale writes return typed 409; all unexpected failures are redacted 500s. The repository validates complete ownership and the precondition in one immediate transaction and never retries automatically.

`PUT /rpg/v1/campaigns/:campaignId/starter-setup` is the explicit trusted-local original-starter operation. It accepts no query and exactly `{ "starterId": "velvet:original-starter@1.0.0+d15042935818" }`; no other ID or caller content is accepted. The accepted ID is derived from the same exact pack ID/version constants used by the recursively frozen shared presentation and server manifest, preventing identity drift. Success is the existing minimal authoritative `CampaignDetailResponse` proving the exact fixed profile and one exact pack. Missing/denied state is non-disclosing 404; a different configuration, any reserved exact profile/pack/definition collision, or an exact starter configuration whose required reserved profile or pack is missing/malformed is typed 409 without repair; malformed requests are 400 and unexpected failures are request-correlated redacted 500s. HEAD is disabled and spoofed identity is ignored.

`PUT /rpg/v1/campaigns/:campaignId/mechanics-starter-setup` is a distinct trusted-local operation requiring both campaign and mechanics feature flags. It accepts no raw query delimiter (including bare `?`) and exactly one built-in identity: `{ "starterId": "srd-5.1:starter@1.2.0+7f94bb928392" }` for the recommended SRD development starter or `{ "starterId": "velvet:mechanics-starter@1.1.0+2f9199b5696d" }` for the legacy Velvet starter. Caller identity, raw catalog/profile/pack/revision/command/idempotency fields, and unknown fields reject. Selection is permitted only before mechanics descendants exist and cannot silently switch later. Feature denial precedes query, strict path, exact JSON media, then strict body. HEAD is absent, every scoped response is `no-store`, success is `200` with no `Location`, and the strict minimal campaign response is path-bound to the selected exact profile and sole exact publication.

The server fixes `local-owner`, observes the campaign administration revision itself, and owns the fixed idempotency identity. Each pre-write classification and post-write proof is one short repository read transaction; no read snapshot spans either write. It calls the existing catalog publication and campaign configuration repository methods as two real transactions, performs no retry, and authoritatively classifies final state after success or failure. Fresh activation is restricted to unconfigured exact-owner campaigns; exact validated active mechanics configuration converges without writes; original-starter, legacy lookalike, or any other configuration is a stable 409 and is never migrated, repaired, or replaced. Missing/denied state is non-disclosing 404 and unexpected/open/integrity/output failures are correlated redacted 500s. The client places both starter choices under one document-lifetime campaign mutation lock. One action issues at most one PUT, then every issued outcome receives exactly one fresh no-store campaign-detail GET; successful reconciliation invalidates older detail generations so late pre-activation reads cannot restore setup controls. The PUT is never automatically repeated, and only exact HTTP 200 is accepted as a mechanics setup success.

`GET /rpg/v1/campaigns/:campaignId/characters/creation-options` is the owner/GM-authorized trusted-local campaign-character creation-options read. The HTTP route always uses fixed unauthenticated trusted-local `local-owner`; callers cannot select or spoof a principal, and the repository determines whether that fixed principal has parent-backed owner/GM creation authority. It accepts one strict 1–128 character campaign resource ID and no query parameters. It returns exactly `{ campaignId, personas, starter }`, where `personas` preserves repository order and contains only bounded unique `{ characterId, name, alreadyUsed }` summaries, and `starter` contains only the fixed basic finalized profile, pack, race, background, and level-1 class metadata. Safe persona-name contracts require nonblank 1–200-code-unit well-formed UTF-16 while retaining valid astral pairs; malformed repository names become redacted 500s. It does not expose full legacy character profiles, controller IDs, private notes, sheets, actors, campaign ownership, or timelines. The response is strictly parsed and `campaignId` must equal the decoded path ID. Literal repository `null`, including missing or denied owner/GM state, maps to the same non-disclosing `RPG_CAMPAIGN_NOT_FOUND` 404; `undefined`, other falsey values, and all other malformed output map to a redacted `RPG_INTERNAL_ERROR` 500, as do repository-open, repository, and wrong-path-output failures. For malformed-percent or overlong exact detail GET/PATCH, starter PUT, and creation-options GET targets, feature denial remains first; when enabled, any raw query is a structured query-free-instance `RPG_INVALID_REQUEST` 400 before campaign-ID 404. An unsupported method against the same malformed/overlong exact resource shape remains absent as correlated `RPG_ROUTE_NOT_FOUND`, does not open the repository, and discloses neither its query nor resource ID. Raw unknown, legacy, and lookalike router responses retain their Fastify-compatible JSON/code/status with generic messages that reflect neither path nor query. HEAD and all non-GET methods are absent.

`GET /rpg/v1/campaigns/:campaignId/characters` is the trusted-local safe roster read. It accepts one strict 1–128 character campaign resource ID and no raw query delimiter, including a bare `?`, and always calls `getCampaignCharacterRoster("local-owner", campaignId)`. The factory/UoW method uses one explicit-column SQLite statement and preserves existing parent-backed owner/GM/player/observer list authorization, including stale-owner and outsider masking. Authorized empty state returns non-null `{ campaignId, characters: [] }` internally and public `200 { "characters": [] }`; denied/missing state returns literal `null` and the non-disclosing campaign 404. Authorized empty does not suppress the independent campaign-attributable integrity aggregate: orphan sheets, actors, private state, classes, attributes, proficiencies, and choices fail loudly, including descendants retained in the requested campaign after a campaign-character root moves elsewhere. Evidence attributed only to another campaign does not poison the requested campaign. Nonempty results are limited to 1,000 with MAX+1 overflow detection, ordered by campaign-character `created_at` then binary ID, and expose exactly `{ id, characterId, name }`. Names reuse the bounded well-formed UTF-16 legacy projection. Aggregate ancestry is validated through evidence only; controller identity, private notes, sheet/actor fields, commands, and unrelated persona fields are never projected. The route strips internal path-binding evidence and strict-parses the public envelope. Repository/open failures, wrong-path output, malformed summaries, and every non-null falsey output are request-correlated redacted 500s. Scoped campaign failure logs retain only generic operation, method, and route-template context; they never serialize caught exceptions, stacks, SQL/schema/output details, or private field names/values, including repeated use of a cached open error. HEAD and all non-GET methods are absent; no campaign configuration or starter is required.

`POST /rpg/v1/campaigns/:campaignId/characters` is the feature-gated trusted-local original-starter creation operation. It accepts one strict 1–128 character campaign path ID, no raw query delimiter (including bare `?`), exact `application/json` with only an optional charset, and exactly `{ "characterId": string }`. Campaign identity is path-owned; controller `local-owner`, exact starter content, classes, empty arrays, null private notes, sheets, and actor state are server-owned. Valid requests invoke `createOriginalStarterCharacterCreationService` once; its preflight and specialized atomic repository write each run at most once. Success strict-parses and binds the returned `characterId` to the request, returns `201 { "character": { "id", "characterId", "name" } }`, and emits no `Location`.

Slice 88 further defines the roster operation's actual authorization/integrity behavior: once an intact owner, GM, player, or observer membership authorizes, the same statement requires exact `campaigns.owner_role = 'owner'`, exactly one owner-role membership, exactly one owner membership matching the campaign pointer, an intact owner principal, and a strict owner membership row. Malformed, duplicate, mismatched, or orphaned owner state is therefore a request-correlated redacted `RPG_INTERNAL_ERROR` 500 for an authorized actor. A stale purported owner, an actor with a missing authorization parent, and an outsider remain masked by the non-disclosing campaign 404.

The roster paragraph's historical statement that all non-GET methods are absent is superseded only for this exact POST. HEAD and every method other than the documented GET and POST remain absent.

Feature denial precedes all validation. When enabled, query rejection precedes strict path, then media, then one generic malformed/empty/schema-invalid `RPG_INVALID_REQUEST` 400; no repository is opened before all are valid. Exact typed unavailable maps to non-disclosing `RPG_CAMPAIGN_NOT_FOUND` 404, exact persona unavailable to stable `RPG_CAMPAIGN_CHARACTER_PERSONA_NOT_FOUND` 404, and exact duplicate/conflict to redacted `RPG_CAMPAIGN_CHARACTER_CREATE_CONFLICT` 409. Same-code lookalikes, corruption, dependency/SQL/repository/open failures, malformed or falsey output, and request/output mismatches are correlated generic `RPG_INTERNAL_ERROR` 500 responses. Its exact detail is outcome-neutral: `Campaign character creation status is unknown; reconciliation with authoritative character list and creation options GETs is required; never retry automatically`. It exposes no cause or campaign/persona ID and does not claim rollback. Logs contain only generic operation/method/route-template context—not exception, body, identifier, header, query, output, or concrete request path data. POST joins method-sensitive malformed/overlong exact `/characters` normalization while GET retains roster semantics and unsupported/lookalike/legacy behavior remains compatible.

There is no idempotency contract, hidden retry, or automatic POST retry. Every unexpected/malformed-output 500 says status is unknown and requires authoritative roster GET plus creation-options GET reconciliation. A write may have committed, so the response never asserts rollback and must never trigger an automatic POST retry.

The same campaign-attributable aggregate also rejects `rpg_actor_resources` whose actor or campaign-character ancestry is missing or belongs to another campaign. This uses existence/count evidence only: resource data is neither selected nor projected, outsider and stale-owner masking remains first, and corruption attributed only to campaign B does not affect a clean campaign A.

Slice 88 changes no schema or HTTP operation count. Its first-review remediation changes the existing roster's actual authorization/integrity behavior: after any intact owner/GM/player/observer membership authorizes, malformed, duplicate, mismatched, or orphaned canonical-owner state is now loud through the existing redacted 500 path rather than passing the roster projection. Stale purported owners, actors with missing authorization parents, and outsiders remain masked as 404. Client follow-up remediation changes only request ordering/state ownership: post-setup options wait for a current exact-configured detail success, pending pre-setup options cannot settle over setup state, and campaign-scoped refresh intent survives failed reconciliation and detail Retry.

**Historical Slice 89 checkpoint:** the second independent server review, second independent client review, and contracts/closeout review all reported no findings after all Slice 88 remediation. Slice 89 then ran the mandated exact gate in order: `npm run typecheck` passed; `npm run build` passed with 130 Vite modules; `npm test` passed with contracts 104 across 7 files, server 1,521 passed plus 1 skipped across 67 files, and client 145 across 6 files; `npm run test:e2e` passed 1. Unit total was 1,770 passed plus 1 skipped; deterministic total was 1,771 passed plus 1 skipped. Live E2E was explicitly excluded and not run. This historical synchronization changed documentation only; no code/tests changed, no verification command was run for that edit, no file was added, and no commit was created. At that checkpoint, no next implementation slice was approved and future work required explicit separate scope.

Setup has dual authority: fixed `local-owner` must be the sole canonical local application owner and the campaign pointer's sole canonical owner membership/principal. Inspection validates attributable campaign data before raw configuration identity, allowing exact configured starter namespace failures to become stable conflicts without hiding unrelated corruption. One preflight snapshot and both specialized immediate write transactions validate the full authority graph, campaign setup state, reserved exact profile, reserved pack across all versions, and complete/captured definition namespace before the first write. Exact manifest installation runs first, exact configuration second, then authoritative detail proof. This is convergent, not atomic: an install may remain after a valid first commit. Missing, extra, malformed, captured, wrong-version, unsealed, or incomplete reserved state conflicts without overwrite or repair. There is no hidden retry or automatic startup. The client exposes setup only to an exact owner, requires confirmation, binds success to owner/exact content, and uses GET—not an automatic PUT—to reconcile ambiguity. In-app back navigation is disabled while a mutation is in memory and reload receives a warning, but browsers cannot guarantee reload cancellation; a completed full reload remains ambiguous and must not be treated as permission to retry.

All 200 counted current RPG operations act for the request's principal or, for the world-making tools, for the fixed literal `local-owner` ([who is asking](#who-is-asking)); authorization and user identity headers are ignored. Without a session cookie this is unauthenticated single-user local convenience, **not authentication or a remote-safe security boundary**. The server defaults to loopback `127.0.0.1`; these routes must remain on a trusted local loopback listener unless a separate real authentication boundary is added. Feature denial precedes query, path, media-type, and body validation. Routes share one lazy app-owned repository and cache either open success or failure for the plugin lifetime; a ready repository closes exactly once.

Schema v15 and the public repository barrel provide campaign lifecycle/settings, audited membership and room administration, checkpoint/fork, recap, role-safe log/receipt reads, and bounded import/export operations. Transfer packages carry strict public gameplay events and portable actor mechanics while omitting private actor state, idempotency keys, credentials, local paths, and usage history. M2.1-M2.11 now expose the reviewed trusted-local HTTP surface for these and the later mechanics domains.

Schema v18 revision 1 and `contentCatalogRepo.ts` provide the repaired M1.2 repository boundary. M2.5 now exposes generic content-pack list/detail, validation, publication, and campaign-content selection routes in addition to the bounded fixed mechanics-starter activation operation. The factory repository purely validates strict `validated-v1` publications. Application-owner publication requires an explicit `idempotencyKey` recorded in an immutable submission receipt; exact retries return the original publication without clock/ID use or writes, changed reuse conflicts, and sealed versions remain immutable. Campaign configuration is restricted to the canonical sole owner, requires `expectedRevision` and `idempotencyKey`, advances `administration_revision` exactly once, and atomically appends a catalog command/event/receipt. Exact retries return the authoritative receipt, changed reuse conflicts, stale requests reject, and compatible later revisions may replace current selection without mutating publication history. There is no automatic retry.

Schema v22 revision 1 completes the repaired M1.3 repository and shared-contract boundary over additive v19-v21 draft storage. M2.6 now exposes draft POST/GET/PATCH and finalization, character-sheet, XP-command, level-up-preview, and level-up-command routes. Standalone draft-abandon and draft-receipt routes remain absent; campaign deletion is archive-only and no physical deletion route exists. Factory callers can create, read, update, abandon, finalize, and read immutable receipts for strict durable or seven-day expiring drafts. Mutations require idempotency identities and revisions where applicable, reject repository-transaction nesting, and are authorized only to a canonical owner, GM, or the draft's eligible player controller. The PATCH adapter binds the draft to the campaign with an authoritative read before mutation. Reads return no private notes or persona profile fields; unrelated players, observers, outsiders, and missing drafts receive no draft projection.

Drafts snapshot the exact current `validated-v1` rules profile, ordered pack versions, and publication digests. They expose four fixed required groups—race, background, one level-one class, and starter kit-or-currency—plus deterministic completion issues and a server-derived preview. Allocation is exactly standard array, exact-budget point buy, bounded manual scores, or server roll. A server roll accepts no result from its caller, requests each of 24 physical d6 values independently from injected RNG range `[1,7)`, forms six canonical 4d6/drop-first-lowest terms using `velvet-4d6-drop-first-lowest-v1`, and persists every die; an exact committed retry returns the original receipt without RNG, clock, ID, or write replay. Expiry is effective at read/command time and never silently rewrites a draft.

Schema v20 binds every draft command to an immutable exact proposed event ID/type/canonical event and canonical result. Additive v21 permits exactly one command, proposal, event, receipt, and matching immutable result snapshot per resulting revision, including create revision zero. Additive v22 makes the old marker unconditionally inert and guards campaign plus every builder child against physical deletion; registering the legacy UDF name grants nothing. No permanent-delete repository method or deletion UDF exists. `request_digest` is informational and retry identity remains canonical `requested_json`. Migration and every current startup validate complete audit/provenance, root-state agreement, and exact equality between `created_by_principal_id` and the immutable create-command actor. Fixed canonical full-SQL attestations reject changed constraints/FKs, same-name no-op triggers, and missing/extra artifacts. Product lifecycle uses archive, and linked personas continue to return `in-use`.

The pure `velvet-character-derived-v1` calculator is the sole authority for max HP, guard/evasion/will defenses, initiative, speed, carrying limit, spell attack, and save DC. Results include fixed formula/input explanations and accept no client override. Finalization revalidates authority, persona/controller eligibility, exact unchanged pins, allocation, level-one definitions, and every fixed choice under one `BEGIN IMMEDIATE`; it then materializes the existing campaign character, sheet, one class, final attributes, proficiencies, resolved choices, actor, null-notes private controller state, and initial health. The same commit stores an immutable derived snapshot, exact starting kit-or-currency grant ledger, one draft revision, and immutable command/event/receipt. M1.5 materializes its repository-owned inventory/wallet state without adding any HTTP route or client/UI. Incomplete, expired, abandoned, stale, pin-drifted, or failed drafts create no playable row, and every failure rolls back the whole attempt. Persona editing remains the separate existing `/characters/:id` concern.

Owner/GM/player/observer catalog projections are structurally distinct. Public roots and closure are persisted at seal time: entire cyclic or acyclic subgraphs reachable only through enemy-private references are absent unless independently reachable from a public root. Player/observer reads attest every public sidecar row and aggregate digest before parsing only reachable values, so private-only names, mechanics, and poisoned values never enter the projection; observers additionally receive presentation metadata only. Campaign-scoped legacy definition reads perform that same row and aggregate verification before consulting reachability. Corrupt validated sidecars fail loudly for owner/GM legacy reads and produce no definition for player/observer legacy reads. Authorized modern reads validate publication identity, profile, canonical digest, report, counts, public attestation, definitions, v10 metadata, exact pins, and complete audit; outsiders are masked first. Publication accepts only the closed `velvet-starter-v1` and `dnd-5e` engine vocabularies and rejects unknown engines, paths, files, URLs, scripts, formulas, executables, multiclass execution, and open-ended effect DSLs. Each validated publication also writes all seven v10 metadata kinds (`enemy-template` maps to `enemy`). Migrated sealed packs remain honest `legacy-v10` without fabricated validation and cannot be selected by the validated operation.

Catalog events and receipts participate in the same contiguous campaign administration revision history as M1.1 events. SQL rejects cross-family command-identity or revision overlap and closes a catalog command only when its actor, target digest, non-empty exact ordered authoritative pins and publication digests, proposed event identity, byte-identical public payload, and exact receipt result agree. Administration list/receipt reads, export, dry-run, import, and apply merge or transfer both immutable families in exact revision order. Schema v17 remains additive over the original v16 sidecars and derives visibility exclusively from strict full definitions rather than trusting caller-stored public JSON. Schema v18 additively seals exact command proposals. Both migrations enumerate their canonical prior tables, columns, indexes, and triggers before writing; incompatible markers reject transactionally.

The separate built-in `velvet:mechanics-starter` catalog is original clean-room material, recursively frozen, digest-versioned, and installed/configured only through explicit repository methods. It is distinct from and does not modify the existing metadata-only `velvet:original-starter` or its current HTTP setup route. No catalog is installed automatically at startup.

Schema v23 introduced the M1.4 single-class progression repository/shared contracts, v24r1 repaired its provenance/integrity graph, and v25r1 completed M1.5 repository behavior. M2.7-M2.11 expose the reviewed resource, mechanics, combat, world, narrative, adventure-turn, and generation-draft HTTP lanes. Current browser client API adapters and workflows consume the RPG boundary; HTTP authority and validation remain server-owned.

Unknown well-formed routes under `/rpg/v1` return structured problems. Pre-routing malformed or overlong IDs are normalized only for reviewed exact campaign shapes, now including both workspace parameters. Feature denial remains first; supported methods return route-appropriate query 400 before path 404, while unsupported methods remain absent. Problem instances retain safe templates only. Malformed unknown, lookalike, and legacy paths retain raw JSON/code/status compatibility and the effective 128-character parameter cap: 101–128 character legacy values still reach existing handlers and 129 remains the same raw 414. A larger internal router allowance exists only so exact nested workspace shapes can strictly normalize either ID before an early compatibility hook restores every other cap response.


### Campaign-character workspace

Workspace GET is actual HTTP `Cache-Control: no-store` behavior on success and scoped errors, including exact malformed-path normalization. The browser client also requests this operation with `cache: "no-store"`.

`GET /rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/workspace` accepts two strict 1–128 character resource IDs and no raw query delimiter, including a bare `?`, and calls only `getCampaignCharacterWorkspace("local-owner", campaignId, campaignCharacterId)`. One explicit-column statement provides a factory statement snapshot or the enclosing UoW snapshot. Parent-backed owner/GM/player/observer access is preserved and exact owner integrity is checked after authorization. The statement also validates campaign-attributable ancestry evidence independently of the selected root: detached or mismatched sheets, actors, private state, classes, attributes, proficiencies, choices, and actor resources are loud even when one valid selected root remains. This evidence includes no private payload, and evidence attributable only to another campaign cannot poison the requested campaign. Selected race/background/class/choice definitions require exact selected-profile sealed pins and valid definition metadata; all collections and resources use MAX+1 bounds and reject malformed raw types, positions, and identities. Stale purported owners, outsiders, missing state, and cross-campaign targets return literal `null` and the same non-disclosing `RPG_CAMPAIGN_CHARACTER_NOT_FOUND` 404. Authorized attributable corruption is loud and becomes a neutral redacted 500.


### Campaign dice

`GET /rpg/v1/campaigns/:campaignId/dice-rolls` and `POST` to the same route require both campaign and mechanics flags, fixed trusted-local `local-owner`, one strict campaign ID, and no raw query delimiter. GET returns exactly `{ characters, rolls }`: characters are contiguous one-based `{ position, name }` entries and rolls are at most 20 newest-first `{ character, occurredAt, result }` entries bound exactly to that list. Newest order is the array's descending revision/event identity order, not timestamp order; canonical `occurredAt` is informational and may regress or equal another roll's timestamp. Duplicate names remain distinguished by position. One explicit bounded statement chooses the latest 20 dice identities before the term join (at most 2,000 valid rows), while complete timeline revisions, all event variants, outside-window corruption, and attributable audit orphans remain validated. Only owner/GM authority is exposed; player, observer, missing, denied, and stale-owner state share non-disclosing campaign 404 behavior.

POST requires exact JSON `{ "character": { "position": integer, "name": string }, "expression": DiceExpression }`. One preflight UoW snapshot resolves exact current position/name, campaign-character and actor ancestry, active timeline, and revision, then closes before ID generation or execution. A separately injected server generator creates one internal value used as command ID and idempotency key. The service constructs exact `roll_actor_dice` with `sourceTurnId: null` and invokes one factory-only executor once without retry. Under one `BEGIN IMMEDIATE`, that executor revalidates current `(created_at,id)` roster ordering, exact safe position/name, campaign-character identity, and actor ancestry before RNG, event ID, clock, or writes, then uses the unchanged generic atomic command path. Rename/insertion/deletion drift is typed 409; malformed persistence remains an internal error. The service validates receipt/event/result and returns `201 { "roll": { "character", "occurredAt", "result" } }` without `Location`. Other failures are neutral commit-ambiguous 500s requiring history refresh and no automatic retry. Responses are `no-store`; IDs/revisions, checks, DCs, narration, raw commands, and private state are excluded. HEAD and methods other than GET/POST remain absent.

The Slice 94 client accepts only that strict request-bound 201 as commit confirmation. It reports latest-history refresh separately and never identifies a particular identity-free entry as that roll or requires its presence. Network, 500, malformed 2xx/body, and other untyped outcomes remain ambiguous regardless of identical history projections. Exact `RPG_CAMPAIGN_DICE_BINDING_CONFLICT` 409 and `RPG_CAMPAIGN_NOT_FOUND` 404 are consumed as known non-commits because the documented service ordering classifies them before execution. Every issued POST still owns one fresh GET, and persistent status offers only a separate GET-only Refresh rolls action. Rapid manual Retry or Refresh pointer/key activation is synchronously limited to one GET until settlement without affecting reconciliation. This is client consumption of the existing statuses and does not change any HTTP semantics.

## M2.1-M2.11 RPG routes

The route tables below record the 92-operation M2.11 historical baseline, not the earlier roadmap proposal; the 3 subsequent M4.6 campaign-content draft operations and 2 M5.1 NPC-presence operations are identified separately below. The shared guarantees in these M2.11 baseline tables apply only to those 92 operations, not to the later M4.6 or M5.1 routes unless explicitly restated. All baseline operations use fixed trusted-local principal `local-owner`; authorization and identity headers are ignored, while body fields that purport to select the caller principal are rejected as unknown fields. All listed baseline operations set `Cache-Control: no-store` on successes and scoped problems, reject unknown object fields, and use strict 1-128 character resource IDs except where a legacy room/session ID is explicitly opaque. Feature denial is `404 RPG_ROUTE_NOT_FOUND` before query, path, media, body, or repository access. Unless a table names a query, any raw query delimiter, including bare `?`, is `400 RPG_INVALID_REQUEST`. JSON writes require `application/json` with at most one optional `charset`; otherwise they return `415 RPG_UNSUPPORTED_MEDIA_TYPE`. Malformed paths or unavailable/denied resources use the route's non-disclosing 404; malformed requests use 400; stale revisions and known conflicts use typed 409; validation-only catalog failure uses 422; unexpected repository or output failure is redacted `500 RPG_INTERNAL_ERROR`. Baseline GET registrations expose no implicit HEAD operation.

Revision-bound writes use the caller's observed authoritative revision. An `idempotencyKey` identifies the exact canonical request: exact committed reuse converges on the immutable result, while changed reuse conflicts. No write is automatically retried. After a lost response or unexpected 500, reconcile through the named authoritative GET or receipt read before any deliberate user action; absence does not by itself prove non-commit where authorization, visibility, or an in-flight write is indistinguishable. Route parameters own campaign, draft, character, actor, pack, principal, room, checkpoint, and command identities; bodies cannot override them.

### Campaign lifecycle and settings (M2.1, 3 operations)

Requires `FEATURE_RPG_CAMPAIGN=true`. Reads are role-structured; repository authority decides the fixed principal's access. Administration mutations require the authorized campaign administration role and advance the campaign administration revision exactly once.

| Method | Route | Strict request | Success envelope |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/administration` | No query/body | `200 { campaign }`, where campaign includes role-safe `status`, `settings`, `activeTimelineId`, `revision`, and `updatedAt` |
| `PATCH` | `/rpg/v1/campaigns/:campaignId/administration` | `{ expectedRevision, idempotencyKey, status?, settings? }`; at least one actual change, settings are a strict partial | `200 { campaign, receipt }` |
| `DELETE` | `/rpg/v1/campaigns/:campaignId/administration` | `{ expectedRevision, idempotencyKey, confirmationName }` | `200 { campaign, receipt }`; archives, never physically deletes |

Lifecycle status is `draft`, `published`, `paused`, `completed`, or `archived`; illegal transitions are `RPG_CAMPAIGN_ADMINISTRATION_TRANSITION_CONFLICT`, other conflicts are `RPG_CAMPAIGN_ADMINISTRATION_CONFLICT`, and stale writes are `RPG_CAMPAIGN_ADMINISTRATION_STALE`. Receipts bind the campaign and one `administration_updated` event with `revisionAfter = revisionBefore + 1`. Reconcile either mutation with the administration GET; never repeat automatically.

### Membership and room administration (M2.2, 5 operations)

Requires `FEATURE_RPG_CAMPAIGN=true`. The fixed principal must have repository-authorized campaign administration access; mutations are owner-controlled and cannot remove or demote the sole canonical owner. These five operations supplement the separately documented room list/attach GET and PUT.

| Method | Route | Strict request | Success envelope |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/memberships` | No query/body | `200 { memberships: [{ principalId, role, createdAt }] }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/memberships` | `{ principalId, role, expectedRevision, idempotencyKey }` | `200 { membership, receipt }` |
| `PATCH` | `/rpg/v1/campaigns/:campaignId/memberships/:principalId` | `{ role, expectedRevision, idempotencyKey }`; principal is path-owned | `200 { membership, receipt }` |
| `DELETE` | `/rpg/v1/campaigns/:campaignId/memberships/:principalId` | `{ expectedRevision, idempotencyKey }`; principal is path-owned | `200 { membership, receipt }` |
| `DELETE` | `/rpg/v1/campaigns/:campaignId/rooms/:sessionId` | `{ expectedRevision, idempotencyKey }`; session ID is once-decoded opaque legacy identity | `200 { attachment, receipt }` |

Membership writes emit `membership_added`, `membership_role_changed`, or `membership_removed`; detach emits `room_detached`. Stale state is `RPG_CAMPAIGN_ADMINISTRATION_STALE`, membership/state conflicts are `RPG_CAMPAIGN_MEMBERSHIP_CONFLICT`, and malformed/missing room identity is `RPG_CAMPAIGN_ROOM_NOT_FOUND`. Reconcile membership ambiguity with the membership GET and room-detach ambiguity with the authoritative room GET; do not retry automatically.

### Timelines, checkpoints, events, and recaps (M2.3, 9 operations)

Requires `FEATURE_RPG_CAMPAIGN=true`. Projections are role-safe for fixed `local-owner`; inaccessible campaigns, timelines, commands, and role-hidden records use the same non-disclosing campaign 404.

| Method | Route | Strict request | Success envelope |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/timelines` | No query/body | `200 { activeTimelineId, timelines }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/events?timelineId=...&afterRevision=...&limit=...` | Exactly `timelineId`, integer `afterRevision >= 0`, and integer `limit` 1-100 | `200 { events, nextAfterRevision }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/commands/:commandId/receipt` | No query/body | `200 { receipt }`, discriminated as public `mechanic`, `administration`, `combat`, or provider-bound `travel` |
| `GET` | `/rpg/v1/campaigns/:campaignId/checkpoints` | No query/body | `200 { checkpoints }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/checkpoints` | `{ timelineId, timelineRevision, label, expectedRevision, idempotencyKey }` | `201 { checkpoint, receipt }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/timeline-forks` | `{ checkpointId, expectedRevision, idempotencyKey }` | `201 { timeline, receipt }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/checkpoint-restores` | `{ checkpointId, expectedRevision, idempotencyKey }` | `201 { checkpointId, timeline, restored, notRestored, receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/recaps` | No query/body | `200 { recaps }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/recaps` | `{ timelineId, throughRevision, selectedSessionIds, visibility, text, expectedRevision, idempotencyKey }` | `201 { recap, receipt }` |

A checkpoint restore (owner or GM) rewinds the world to the checkpoint in one transaction: it forks a timeline from the checkpoint, makes it active, and sets current state back with compensating writes, leaving ledgers and receipts intact and only ever advancing revisions. It is refused while a turn, Director run, or content generation is outstanding, ends an active encounter, and rolls back entirely if any covered domain cannot be restored. `restored` and `notRestored` say in plain words what was and was not rewound. After a restore or fork, the transcript, recall, scene summaries and Director history show the new timeline's records plus what each ancestor held when its checkpoint was made; later turns are hidden, and inherited turns cannot be retried. `timeline-forks` creates a timeline and restores attributes and resources only. Autonomous campaigns also checkpoint automatically before a player-declared fight and every 10 completed turns; only the newest 20 automatic checkpoints are listed and restorable, and they are not exported. Checkpoints made before world snapshots existed, or imported from an export, cannot be restored.

Event pages are ascending after the supplied revision and return a nullable next cursor. Timeline, checkpoint, and recap collections are bounded; recap visibility is `members` or `gm-only`, session IDs remain opaque, and private command/campaign identities are omitted from the public receipt projection. The strict `travel` variant contains only `{ kind: "travel", destination, revisionBefore, revisionAfter, occurredAt }`; it requires a fully verified v48 provider binding and player-visible route/destination/discovery state, otherwise the same masked not-found semantics apply even to the local owner. Mutations advance administration revision once and use typed administration stale/conflict errors. Reconcile checkpoint, fork, recap, or linked travel display through authoritative reads; never retry automatically.

### Content catalog and campaign pins (M2.5, 7 operations)

Requires both `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`. Owner catalog operations use fixed application owner `local-owner`; campaign reads are role-structured and campaign configuration requires the canonical sole owner.

| Method | Route | Strict request | Success envelope |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/content-packs?cursor=...&limit=...` | Optional opaque `cursor` and integer `limit` 1-100 only; validated publications are fixed server-side | `200 { publications, nextCursor }` |
| `GET` | `/rpg/v1/content-packs/:packId/versions/:packVersion` | No query/body; strict pack ID and content-pack version | `200 { catalog }` owner projection with publication, provenance, and definitions |
| `POST` | `/rpg/v1/content-packs/validate` | `{ manifest, definitions }`; no client idempotency key | `200 { report: { valid, issues, normalizedSummary } }`; no persistence |
| `POST` | `/rpg/v1/content-packs` | `{ idempotencyKey, manifest, definitions }` | `201 { catalog }` after validated immutable publication |
| `GET` | `/rpg/v1/campaigns/:campaignId/content` | No query/body | `200 { content }` with compatibility, exact pins/digests, and issues |
| `PUT` | `/rpg/v1/campaigns/:campaignId/content` | `{ rulesProfileId, contentPacks: [{ packId, packVersion }], expectedRevision, idempotencyKey }`; 1-64 unique pack IDs | `200 { content, receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/content-packs/:packId/versions/:packVersion` | No query/body | `200 { catalog }` using the caller role's GM, player, or observer projection |

The manifest owns exact pack/version/digest, rules metadata, compatibility, provenance, and presentation metadata; definitions use the closed catalog vocabulary. Validation failures are `422 RPG_CONTENT_CATALOG_INVALID`, stale campaign pin writes are `RPG_CONTENT_CATALOG_STALE`, and identity, idempotency, sealing, compatibility, or selection conflicts are `RPG_CONTENT_CATALOG_CONFLICT`. Publication ambiguity is reconciled with exact owner detail; pin ambiguity with campaign content GET. Neither write is automatically retried.

### Character builder and progression (M2.6, 12 operations)

Requires both `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`. Fixed `local-owner` must be the canonical owner/GM or eligible player controller required by the repository. Draft paths bind both campaign and draft; character paths bind campaign and campaign-character.

| Method | Route | Strict request | Success envelope |
| --- | --- | --- | --- |
| `POST` | `/rpg/v1/campaigns/:campaignId/character-drafts` | `{ personaId, durability: "durable"|"expiring", allocation, idempotencyKey }`; allocation is `standard-array`, exact-budget `point-buy`, bounded `manual`, or result-free `server-roll` | `201 { draft, receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/character-drafts` | No query/body | `200 { drafts }`: at most 20 active, unexpired drafts, newest first; a player sees their own, owner/GM see all |
| `GET` | `/rpg/v1/campaigns/:campaignId/character-drafts/:draftId` | No query/body | `200` strict draft view |
| `PATCH` | `/rpg/v1/campaigns/:campaignId/character-drafts/:draftId` | `{ expectedRevision, idempotencyKey, selections?, allocation? }`, at least one; selections are a nonempty strict partial race/background/class/starter grant/prepared spells; allocation is `standard-array`, exact-budget `point-buy` or bounded `manual` for the draft's six abilities (never `server-roll`; use reroll) | `200 { draft, receipt }`; an allocation is stored append-only per revision and finalization uses the newest of creation, reroll and reallocation |
| `POST` | `/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/preview` | `{ basedOnRevision, candidates: [{ key, change }] }`, 0-24 unique keys; JSON only; writes nothing | `200 { basedOnRevision, current, candidates }`; each entry has `valid`, `issues` (`invalid-change`, `option-unavailable`, `allocation-invalid`, `draft-locked`), `normalizedChange` (fills prepared spells on a class change), `finalScores`, `derived` (once race and class are set) and `completion`; a stale `basedOnRevision` is `409 CHARACTER_DRAFT_STALE` |
| `GET` | `/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/presets` | No query/body | `200 { presets }`: one complete quick build per class in the draft's pins (ancestry, standard array in class order, background, kit, prepared spells), each with its derived numbers |
| `POST` | `/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/finalize` | `{ expectedRevision, idempotencyKey }` | `201 { character, sheet, resources: [{ name: "health", current, max }], receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/sheet` | No query/body | `200 { sheet, derived, progression }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/progression` | No query/body | `200 { progression }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/progression/preview` | `{ selections: [{ choiceId, ability }] }`, maximum 32; read-only, no key | `200 { preview }` with `previewRevision` and opaque `previewToken` |
| `POST` | `/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/xp-commands` | `{ amount, reason, expectedRevision, idempotencyKey }`; amount 1-1,000,000 | `200 { progression, receipt }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/characters/:campaignCharacterId/progression/apply` | `{ previewRevision, previewToken, selections, idempotencyKey }`; token is the exact 64-hex preview proof | `200 { progression, receipt }` |

Draft reads omit controller/role and private persona state; finalization omits persona, actor, command, and audit identities while proving derived stats and starting grants. Draft errors are `CHARACTER_DRAFT_NOT_FOUND`, `_STALE`, `_EXPIRED`, `_CONFLICT`, `_INCOMPLETE` 422, or `_UNAVAILABLE` 503. Sheet absence is `RPG_CAMPAIGN_CHARACTER_NOT_FOUND`; progression absence, stale, and conflict are `RPG_CHARACTER_PROGRESSION_NOT_FOUND`, `_STALE`, and `_CONFLICT`. Reconcile known draft mutations/finalization with draft GET and playable character reads, and progression writes with progression/sheet GET; no automatic retry.

### Actor resources, inventory, economy, and rest (M2.7, 8 operations)

Requires both `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`. Fixed `local-owner` is authorized by campaign membership and actor control rules. Campaign and source actor are path-owned; command bodies contain no principal or source actor override.

| Method | Route | Strict request | Success envelope |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/resources` | No query/body | `200 { resources, revision }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/resource-commands` | `{ kind: "change", resourceName, amount, expectedRevision, idempotencyKey }`; signed nonzero integer amount | `200 { resources, receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/inventory` | No query/body | `200 { entries, equipment, capacity, revision }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/inventory-commands` | `equip`, `unequip`, `consume`, `drop`, or `gift` discriminator with exact slot/entry/item/quantity/recipient fields plus revision/key | `200 { inventory, receipt }` |

Adventure turns expose no generic inventory mutation tool. Outside combat, the server may advertise `exact_inventory_action.select` with candidates derived only from the controlled actor's current inventory and eligible session recipients. Provider arguments are exactly an opaque candidate ID and digest. Equip/unequip can execute without confirmation; drop/gift/consume require controller confirmation. Adventure consume is deliberately inventory removal only and does not apply or narrate catalog effects.

Outside combat, adventure turns may advertise `exact_power_use.select` from the controlled actor's authoritative known-power `legalCommands`, and `exact_rest.select` only when the rest service reports recoverable short- or long-rest state. During the controlled actor's current turn, `exact_combat_power.select` separately advertises encounter-owned exact single-target damage, healing, and deterministic self/ally persistent effects. Providers select only candidate ID and digest. Exact powers, targets, costs, execution pins, actor/combat revisions, rolls, resistance adjustments, effects, concentration replacement, turn advancement, rest kind, and recovery remain server-owned and are revalidated atomically after required controller confirmation. Public receipts expose readable names and numeric outcomes without private IDs; narration is grounded only in those verified receipts.
| `GET` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/wallet` | No query/body | `200 { wallet, revision }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/shops/:shopId` | No query/body | `200 { shop: { name }, stock, currencies }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/npcs/:npcId/shop` | No query/body | `200 { association: { npcId, vendorLabel, shopId, shopLabel } }`; a missing association or missing membership is the same non-disclosing `RPG_SHOP_NOT_FOUND` 404 |
| `POST` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/economy-commands` | `request_purchase_quote { shopId, item, quantity, ... }`, `purchase_from_shop { quoteId, ... }`, `propose_bilateral_trade { tradeId, recipientActorId, offered, requested, ... }`, `accept_bilateral_trade { tradeId, ... }`, or `cancel_bilateral_trade { tradeId, ... }`; every variant includes `expectedRevision`, `idempotencyKey` | `200` discriminated `{ type, quote|purchase|trade, receipt }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/vendor-sale-quotes` | `{ entryId, quantity, idempotencyKey }`; the server resolves the present vendor, shop, buy policy, and payout | `200 { quote: { quoteId, shopId, entryId, quantity, payout, expiresAt, expectedRevision } }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/actors/:actorId/rest-commands` | `{ type: "take_short_rest"|"take_long_rest", expectedRevision, idempotencyKey }` | `200 { actorState, receipt }` |
| `POST` | `/rpg/v1/actors/:actorId/camp-commands` | `{ campaignId, expectedRevision, idempotencyKey }` | `200 { campaignId, sessionId, locationId, elapsedMinutes, receipt }` |

All command receipts prove one revision advance and omit route-owned identities. Authorization/absence maps to domain-specific non-disclosing `RPG_ACTOR_RESOURCE_NOT_FOUND`, `RPG_ACTOR_INVENTORY_NOT_FOUND`, `RPG_ACTOR_ECONOMY_NOT_FOUND`, `RPG_SHOP_NOT_FOUND`, or `RPG_ACTOR_REST_NOT_FOUND`; stale and conflict codes use the corresponding domain prefix. Quote expiry, exhausted stock, inventory capacity/binding/slot failures, negative resource state, and illegal rest state are conflicts. Reconcile resource, inventory, economy, and rest ambiguity with fresh resources/inventory/wallet reads as applicable; a shop GET refreshes catalog stock but is not proof that a purchase did or did not commit. Never retry automatically.

## M2.4 and M2.8-M2.11 details

The routes in this section use strict resource IDs and strict JSON objects: unknown fields reject, JSON writes require `application/json` with at most one optional `charset`, and all routes send at least `Cache-Control: no-store` on successes and scoped problems. The adventure transcript and initial-reconciliation reads instead send `private, no-store`, and a successful adventure stream sends `private, no-store, no-transform`. Except for the four explicitly documented GET query schemas (campaign export, combat log, adventure transcript, and initial-turn reconciliation), a raw query delimiter, including bare `?`, rejects. GET routes expose no HEAD alias. Missing, unavailable, or unauthorized resources are non-disclosing 404s; stale revisions and known state conflicts are 409s; malformed requests are 400 and unsupported media types are 415.

For M2.8-M2.10, every command request includes an `idempotencyKey`, every mutable existing aggregate also requires `expectedRevision`, and command receipts expose `{ idempotencyKey, revisionBefore, revisionAfter, occurredAt }` with `revisionAfter = revisionBefore + 1`. Encounter creation is the exception exposed without a receipt and creates revision 1. M2.4 import apply instead returns the campaign-administration receipt projection, including command/campaign/type/event provenance; M2.11 adventure turns expose proposal-linked `{ commandId, proposalId, linkedAt }` receipts, while generation apply exposes its draft-only receipt projection. Across these lanes, an exact committed retry returns the immutable prior result or receipt without advancing revision or repeating effects, and changed key reuse conflicts. An unexpected 500 or lost response is commit-ambiguous: reconcile with the authoritative GET and never retry automatically. Route parameters own campaign, actor, encounter, combat, quest, faction, NPC, and storyline identity; bodies cannot select the trusted-local principal.

### Campaign transfer (M2.4)

Requires `FEATURE_RPG_CAMPAIGN=true` and fixed `local-owner`.

| Method | Route | Strict request | Success |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/export?includeMessages=true\|false` | Exactly one literal `includeMessages` query and no body | `200` JSON attachment `{ package, messages }` |
| `POST` | `/rpg/v1/campaign-imports` | `{ package, mode: "dry-run" }` | `200 { importId, report }` |
| `POST` | `/rpg/v1/campaign-imports/:importId/apply` | `{ idempotencyKey, conflictResolutions: [] }` | `200 { campaign, receipt }` |

The versioned export `package` is `{ formatVersion, exportedAt, campaign: { name, status, settings, administrationRevision }, timelines, activeTimelineSourceId, content, records: { actors, checkpoints, recaps, memberships, roomAttachments, administration: { events, receipts } }, excluded }`. `excluded` is exactly `["credentials", "localPaths", "usageHistory", "privateActorState"]`. `messages` is either `{ included: false }` or `{ included: true, rooms: [{ sessionId, activeLeafId, messages }] }`; included rooms exactly match room attachments and message IDs, parent links, and active leaves are validated. Export enforces 1,000,000 UTF-8 bytes and 10,000 records, returns `422 RPG_CAMPAIGN_EXPORT_LIMIT_EXCEEDED` when exceeded, and supplies attachment, exact content-length, and `nosniff` headers.

Dry-run validates bounded, well-formed Unicode and the complete package graph without changing campaign state. Its report is `{ valid, conflicts, missingReferences, warnings, counts: { timelines, events, actors, checkpoints, recaps, memberships, roomAttachments } }`; the package hash remains server-side. Apply accepts only an unchanged, valid staged import, supports no conflict-resolution vocabulary yet (the array must be empty), and atomically creates the imported campaign. Missing staged imports are 404; stale, invalid, changed, or identity-conflicting imports are 409. Exact apply retries converge on the original `import_applied` receipt; ambiguous outcomes require campaign-list reconciliation.

### Actor checks, powers, and effects (M2.8)

Requires both `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`, with fixed `local-owner`.

| Method | Route | Strict request | Success |
| --- | --- | --- | --- |
| `POST` | `/rpg/v1/actors/:actorId/check-commands` | Discriminated `{ kind, skillOrAttribute, difficultyRef?, targetActorId?, expectedRevision, idempotencyKey }` | `200 { check: { terms, modifier, total, target, outcome }, receipt }` |
| `GET` | `/rpg/v1/actors/:actorId/powers` | No query/body | `200 { known, prepared, slots, uses, legalNow, legalCommands, revision }` |
| `POST` | `/rpg/v1/actors/:actorId/power-commands` | `{ powerRef, targetIds, choices: [], expectedRevision, idempotencyKey }` | `200 { resolution, actorStates, receipt }` |
| `GET` | `/rpg/v1/actors/:actorId/effects` | No query/body | `200 { effects, concentration, revision }` |
| `POST` | `/rpg/v1/actors/:actorId/effect-commands` | Apply, remove, or advance-duration command plus revision/idempotency fields | `200 { effects, receipt }` |

Check `kind` is `ability`, `skill`, `save`, `attack`, or `opposed`; named `difficultyRef` is `easy`, `standard`, `hard`, or `very-hard`, and numeric modifiers, totals, and DCs are server-owned. Opposed checks require `targetActorId`; attack permits it. Power targets are unique (maximum 32), the current starter accepts no choices, costs come from exact pinned definitions, and responses contain typed costs, rolls/outcomes, state deltas, authoritative source/target actor states, slots, finite uses, and active effects. Effect commands are `{ kind: "apply", effect: { source, modifiers, duration, recovery, stacking }, ... }`, `{ kind: "remove", effectId, ... }`, or `{ kind: "advance-duration", effectId, rounds, ... }`; stacking is either `{ kind: "coexists" }` or `{ kind: "concentration", concentrationId }`. Public effects expose source, modifiers, duration, recovery, stacking, and application time, but omit campaign, command, and private provenance.

### Encounters and combat (M2.9)

Requires `FEATURE_RPG_CAMPAIGN=true`, `FEATURE_RPG_MECHANICS=true`, and `FEATURE_RPG_COMBAT=true`, with fixed `local-owner`.

| Method | Route | Strict request | Success |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/encounters` | No query/body | `200 { encounters }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/encounter-setup-candidates` | No query/body | `200 { sessions, actors, enemies, teams }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/encounters` | `{ sessionId, name, combatants, idempotencyKey }` | `201 { encounter }` |
| `POST` | `/rpg/v1/encounters/:encounterId/cancel-commands` | `{ expectedRevision, idempotencyKey }` | `200 { encounter, receipt }` |
| `POST` | `/rpg/v1/encounters/:encounterId/start-commands` | `{ expectedRevision, idempotencyKey }` | `200 { combat, receipt }` |
| `GET` | `/rpg/v1/combats/:combatId` | No query/body | `200 { round, currentCombatant, combatants, legalActions, revision }` |
| `GET` | `/rpg/v1/combats/:combatId/log?afterSequence=N&limit=N` | Exactly `afterSequence` 0-1,000,000 and `limit` 1-100 | `200 { entries, nextAfterSequence }` |
| `POST` | `/rpg/v1/combats/:combatId/action-commands` | `{ legalActionId, targetIds, choices: [], expectedRevision, idempotencyKey }` | `200 { resolution, combat, receipt }` |
| `POST` | `/rpg/v1/combats/:combatId/enemy-turn-commands` | `{ expectedRevision, idempotencyKey }` | `200 { resolution, combat, receipt }` |
| `POST` | `/rpg/v1/combats/:combatId/end-commands` | `{ expectedRevision, idempotencyKey }` | `200 { encounter, rewards, receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/combats/:combatId/command-results/:idempotencyKey` | No query/body; all three path values are strict IDs | `200 { operation: "action", result: { resolution, combat, receipt } }` or `200 { operation: "end", result: { encounter, rewards, receipt } }` |
| `GET` | `/rpg/v1/combats/:combatId/consumable-actions` | No query/body | `200` with the exact server-derived supported consumable actions |
| `POST` | `/rpg/v1/combats/:combatId/consumable-actions/commands` | Exact server action evidence plus expected acting/target revisions and idempotency key | `200` exact bound immutable result and receipt |
| `GET` | `/rpg/v1/combats/:combatId/consumable-actions/results/:idempotencyKey` | No query/body; strict combat ID and idempotency key | `200` exact immutable command result |

Encounter setup candidates expose only attached encounter-free sessions, healthy encounter-free actors, exact currently pinned public enemy-template identities, display labels, and fixed ally/enemy team assignment. The candidate endpoint never exposes catalog mechanics, private tactics, or arbitrary IDs. Encounter combatants are either `{ kind: "actor", actorId, team }` or `{ kind: "enemy", template, team }`; runtime IDs, HP, initiative, and mechanics are server-owned. Combat state exposes bounded combatants and a revision-bound legal-action allowlist of `attack`, `power`, `item`, `defend`, `flee`, `end-turn`, `stabilize`, or `death-save`. The current action command accepts at most one target and no choices, and resolves only the server-returned legal action; callers cannot submit damage, DC, HP, initiative, or turn order. D&D enemy turns are separate server-owned commands: the body supplies no target, tactic, action, or damage, and the server resolves one exact pinned basic attack or ends the turn. Log entries are ascending `{ logEntryId, sequence, occurredAt, event }`. Ending combat returns unique per-actor currency reward bundles recorded as claims; it does not settle wallets.

The command-result GET is a read-only immutable-receipt reconciliation operation and never executes a combat command. It uses fixed `local-owner` and ignores caller authorization/principal headers. The campaign, combat, and idempotency path values jointly locate the result; action results are visible to a GM or the controlling principal for the acting actor, while end results require GM authority. Success is the same strict public action or end result returned by its command, wrapped in the `operation` discriminator, with private campaign and command IDs absent. Feature denial is `404 RPG_ROUTE_NOT_FOUND`; malformed path values, a missing receipt, a campaign/combat mismatch, or denied authority are the same non-disclosing `404 RPG_COMBAT_NOT_FOUND`; any query is `400 RPG_INVALID_REQUEST`; malformed/corrupt output and unexpected repository failures are redacted `500 RPG_INTERNAL_ERROR`. After a lost or ambiguous action/end response, use this GET with the original campaign ID, combat ID, and idempotency key; `200` proves the immutable committed result, while `404` does not authorize an automatic command retry because authority or availability may be indistinguishable.

The separate consumable lane supports only exact pinned category-`consumable` inventory with quantity one and ordered damage, healing, or health/guard/focus resource effects. Every consumable modifier duration is contract-ineligible: `instant` reports `instant-modifier-semantics-unavailable`, while every noninstant duration reports `noninstant-modifier`. Modifier descriptors, settlements, legal actions, and runtime execution do not exist in this lane; no successful historical consumable modifier result exists. Conditions, spell slots, other unsupported effects, and nonconsumables likewise do not appear as legal actions. The shared catalog and power modifier contracts are unchanged, and power use retains its existing receipt-only instant-modifier outcome without an active effect or state delta. The server owns target, quantity, effect plan, revisions, and one-action cost; this lane does not widen the legacy combat action union. Before issuing POST, the browser durably records an ambiguity marker. It issues at most one POST, never retries automatically, and after success or uncertainty reconciles the exact result plus authoritative combat, log, and consumable actions. A redacted unexpected 500 is ambiguous; the exact-result GET is the recovery operation.

### World and narrative state (M2.10)

Requires both `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`, with fixed `local-owner`. Read responses are GM projections for that principal; public schemas still structurally distinguish player-safe projections. World, NPC, and faction reads expose the current revision in `X-World-Revision`; quest reads use `X-Quest-Revision`; story reads use `X-Story-Revision`.

| Method | Route | Strict request | Success |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/world` | Optional `sessionId` query (scopes the room; omitted fails closed when several rooms are attached); no body | `{ currentLocations, visibleLocations, visibleConnections }` |
| `POST` | `/rpg/v1/actors/:actorId/travel-commands` | `{ connectionId, partyActorIds, expectedRevision, idempotencyKey }` | `{ locations, discoveries, receipt }` |
| `GET`, `POST` | `/rpg/v1/campaigns/:campaignId/npcs` | GET: none; POST: `{ personaId, publicState, privateState, expectedRevision, idempotencyKey }` | `{ npcs, relationships }` or `201 { npc, receipt }` |
| `POST` | `/rpg/v1/npcs/:npcId/relationship-commands` | `{ subjectActorId, affinityDelta, trustDelta, fearDelta, reason, expectedRevision, idempotencyKey }` | `{ relationship, receipt }` |
| `GET`, `POST` | `/rpg/v1/campaigns/:campaignId/factions` | GET: none; POST: `{ name, publicState, privateState, expectedRevision, idempotencyKey }` | `{ factions, standings }` or `201 { faction, receipt }` |
| `POST` | `/rpg/v1/factions/:factionId/reputation-commands` | `{ subjectActorId, delta, reason, expectedRevision, idempotencyKey }` | `{ standing, receipt }` |
| `POST` | `/rpg/v1/factions/:factionId/reaction-commands` | `{ subjectActorId, delta, reason, sourceCommandId, expectedRevision, idempotencyKey }` | `{ standing, receipt, sourceObservationId }` |
| `POST` | `/rpg/v1/factions/:factionId/relation-commands` | `{ toFactionId, disposition, expectedRevision, idempotencyKey }` | `{ relation, receipt }` |
| `POST` | `/rpg/v1/factions/:factionId/actor-membership-commands` | `{ actorId, role, expectedRevision, idempotencyKey }` | `{ membership, receipt }` |
| `POST` | `/rpg/v1/factions/:factionId/npc-membership-commands` | `{ npcId, role, expectedRevision, idempotencyKey }` | `{ membership, receipt }` |
| `GET`, `POST` | `/rpg/v1/campaigns/:campaignId/quests` | GET: none; POST: `{ quest, expectedRevision, idempotencyKey }` | `{ quests, objectives, journal }` or `201 { quest, definition, projection, revision, receipt }` |
| `POST` | `/rpg/v1/quests/:questId/commands` | Accept, advance-objective, abandon, or claim-reward plus revision/idempotency fields | `{ quest, receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/story` | No query/body | GM `{ storylines, nodes, edges, plotPoints, clues }` or player `{ visibleNodes, discoveredClues }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/storylines` | `{ storyline, expectedRevision, idempotencyKey }` | `201 { storyline, story, receipt }` |
| `POST` | `/rpg/v1/storylines/:storylineId/commands` | `{ kind, targetId, data, expectedRevision, idempotencyKey }` | `{ story, receipt }` |

Travel parties contain 1-16 unique actor IDs and must include the path actor; the server validates one campaign/session, adjacency, discovery, and actor ancestry. NPC public state is `{ name }`; GM private state is `{ goals, gmNotes, merchantState }`. Relationship deltas are each -100 to 100 and at least one must be nonzero. Faction public state is `{ description }`; private state is `{ gmNotes, visibility }`, where creation requires `public` or `gm`; reputation delta is a nonzero integer from -10,000 to 10,000.

A new quest supplies its own bounded quest/objective/reward IDs, storyline ancestry, title/description/visibility, at least one objective with same-quest dependency IDs and target progress, optional rewards, and nonblank journal text. Quest commands are `{ kind: "accept", ... }`, `{ kind: "advance-objective", objectiveId, ... }`, `{ kind: "abandon", ... }`, or `{ kind: "claim-reward", actorId, rewardId, ... }`. **Claim-reward requires both `actorId` and `rewardId`.** Player quest projections omit storyline ancestry and GM-only graph data.

A storyline creation body contains `{ storyline: { storylineId, title, summary, nodes, edges, plotPoints, clues }, expectedRevision, idempotencyKey }`. IDs are unique, edges and sources remain within the storyline, edges are acyclic, and reveal thresholds are bounded by available sources. Story commands are `reveal-node`, `resolve-node`, `reveal-clue` with `data: {}`, or `answer-plot-point` with `data: { answer }`; cross-story and cross-campaign targets conflict. Player story responses omit hidden nodes, clue truth, answers, and GM notes structurally.

### Adventure turns and generation drafts (M2.11)

The eight M2.11 baseline operations and the later transcript read listed below require `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`, with fixed trusted-local `local-owner` on the default loopback listener. Caller-supplied authorization and principal headers are ignored; this is not remote authentication. Feature denial occurs before repository access. Every success and scoped problem is at least `Cache-Control: no-store`; the transcript and initial-reconciliation GETs use `private, no-store`, and a successful stream uses `private, no-store, no-transform`. Only the documented transcript and initial-reconciliation query schemas accept a query; every other route rejects any raw query delimiter. Their GET registrations have no HEAD alias, writes require exact JSON with at most one optional `charset`, and all objects are strict.

| Method | Route | Strict request | Success |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/rooms/:sessionId/play-bootstrap` | No query/body; strict campaign ID and once-decoded opaque, untrimmed legacy session ID | `200 { campaignId, sessionId, expectedRevision, session, principal, playableActors }` |
| `GET` | `/rpg/v1/adventure-turns/transcript?campaignId=...&sessionId=...` | Exactly one strict campaign ID and session ID; no other query fields | `200 { campaignId, sessionId, turns }` with at most 32 completed exchanges, oldest first |
| `POST` | `/rpg/v1/adventure-turns/stream` | Initial `{ campaignId, sessionId, actorId, declaration, sheetReferences?, expectedRevision, idempotencyKey }`, narration derivative `{ variant: "narration-retry"|"narration-swipe", campaignId, sessionId, actorId, priorTurnId, expectedRevision, idempotencyKey }`, or resume `{ resumeToken }`; variants cannot overlap | `200` SSE with `X-Adventure-Turn-Id` |
| `GET` | `/rpg/v1/adventure-turns/reconcile-initial?campaignId=...&sessionId=...&actorId=...&idempotencyKey=...` | Exactly one each of the four strict query fields and no body | `200 { result: AdventureTurnGetResponse | null }` |
| `GET` | `/rpg/v1/adventure-turns/:turnId` | No query/body | `200 { turn, proposals, confirmation, receipts, narrationStatus, resumeToken? }` |
| `POST` | `/rpg/v1/adventure-turns/:turnId/confirm` | `{ proposalIds, decision: "approve"|"reject", expectedRevision, idempotencyKey }` | `200 { turn, resumeToken? }` |
| `POST` | `/rpg/v1/generation-drafts` | `{ campaignId, kind, brief, constraints, idempotencyKey }` | `201 { draft, provenance, changes, validationIssues }` |
| `GET` | `/rpg/v1/generation-drafts/:draftId` | No query/body | `200 { draft, provenance, changes, validationIssues }` |
| `POST` | `/rpg/v1/generation-drafts/:draftId/apply` | `{ selectedChanges, expectedRevision, idempotencyKey }` | `200 { draft, application, receipts }` |

The play bootstrap is an authoritative role-safe read for the fixed local principal. `session` is exactly `{ attached: true, attachedAt, active, adventureEligible }`; `principal` is exactly `{ role, control }`, with owner/GM mapped to `all`, player to `controlled`, and observer to `none`; `playableActors` contains at most 12 session-order `{ actorId, name }` values, exposing all actors for owner/GM, only locally controlled actors for player, and none for observer. The opaque session ID is preserved without trimming or resource-ID normalization. Adventure eligibility is true only for a published campaign, an active non-stopped attached session, and a session ID that also satisfies the strict resource-ID requirement of the stream. Missing campaign, denied/stale authority, absent or detached room, and unavailable play state are non-disclosing `404 RPG_CAMPAIGN_PLAY_NOT_FOUND`; malformed campaign or session path values use that same 404; a query is `400 RPG_INVALID_REQUEST`; feature denial and unsupported methods are `404 RPG_ROUTE_NOT_FOUND`; corrupt ancestry, ownership, session, participant, actor/controller state, response-shape failure, request/output mismatch, and repository failures are redacted `500 RPG_INTERNAL_ERROR`.

The initial stream declaration is trimmed, nonblank, and at most 8,000 characters; `expectedRevision` is the observed campaign administration revision. Narration retry/swipe requests contain no declaration: they bind a new narration-only turn to one exact terminal prior turn with the same campaign, session, and actor, reuse its declaration and durable receipts, and never rerun mechanics. `proposalIds` and `selectedChanges` are nonempty unique arrays, bounded to 32 and 64 respectively. Confirmation `expectedRevision` is the observed turn revision; apply `expectedRevision` is the observed draft revision. Initial creation, narration derivatives, confirmation, draft creation, and draft apply are idempotent under their supplied key: an exact committed retry returns the durable prior result without repeating effects, while changed key reuse, stale revisions, expired confirmation, unknown selected changes, or incompatible durable state returns 409. Draft apply durably performs review then apply, advancing a fresh staged draft by two revisions. No write is automatically retried.

Optional initial `sheetReferences` is an array of at most 16 unique strict `{ section, key }` selectors (key length 1–2,000). Sections are `identity`, `classes`, `attributes`, `derived`, `progression`, `proficiencies`, `choices`, `resources`, `inventory`, `powers`, `effects`, and `calculations`. `gameplaySheetEntries` in the shared contracts supplies exact keys; labels are never identifiers. Clients cannot supply an actor inside a selector, values, labels, or catalog facts. The repository checks authority and resolves selectors from the acting character's current authorized sheet in the creation transaction. Unknown/removed entries return 409 before a turn is created; unavailable powers remain valid references. Exact replay uses the original snapshot, not a fresh read. Derivatives inherit it and reject new selectors.

The transcript is the authoritative DM conversation for campaign play. Each entry is `{ turnId, actorId, declaration, sheetContext?, narration, completedAt }` and collapses an original declaration plus its derivative chain to the latest completed narration. `sheetContext` entries are `{ reference: { section, key }, label, value, catalogReference? }`, with labels up to 400 and values up to 4,000 characters. Longer effect/calculation detail is explicitly marked as omitted. These are server-resolved declaration-time references, not receipts or instructions. Incomplete turns are omitted. Legacy room messages are not part of this transcript and the client labels them read-only pre-campaign history. The public `turn` field order is `{ turnId, campaignId, sessionId, actorId, mode, priorTurnId, declaration, sheetContext?, state, revision, createdAt, updatedAt }`; `mode` is `original`, `narration-retry`, or `narration-swipe`, and `priorTurnId` is a strict ID or `null`. State is `declared`, `proposed`, `awaiting-confirmation`, `confirmed`, `mechanics-committed`, `narrating`, `completed`, `cancelled`, or `failed`. Each role-structural proposal is `{ proposalId, position, toolName, proposedAt, policy, confirmation }`. Proposal confirmation is `{ state: "not-required" }`, `{ state: "pending", expiresAt }`, or `{ state: "decided", decision: "approved"|"rejected", decidedAt }`; decision identity, principal, expected revision, idempotency key, and expiry are absent. The aggregate confirmation is separately `{ state: "none" }`, `{ state: "pending", proposalIds, expiresAt }`, or `{ state: "decided", decisions: [{ proposalId, decision, decidedAt }] }`. Public receipts are `{ commandId, proposalId, linkedAt }`, and narration status is `{ status, text, source }`, where status is `none`, `pending`, `in-progress`, `completed`, or `failed`, text is nullable, and source is `provider-assisted`, `deterministic-fallback`, or `null`. Timeline identity, campaign revision, provider-call metadata, tool arguments, and proposal execution bindings are structurally absent from the HTTP turn projection. Proposal execution bindings are private server/repository state and are not an HTTP contract.

SSE opens with `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: private, no-store, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`, and the strict durable turn identity in `X-Adventure-Turn-Id`. The identity header is set before SSE framing for initial, narration-derivative, and resume requests, so it remains the reconciliation key if no body frame arrives. Each data frame uses the event name matching its JSON envelope and exact top-level field order `{ type, sequence, timestamp, payload }`; sequence starts at 0 for each connection and increments by one, and timestamp is canonical UTC. The closed event vocabulary and exact payload field order are:

| Event | Exact payload | Conditionality |
| --- | --- | --- |
| `turn_started` | `{ turn }` using the exact public turn projection above | Initial and narration-derivative streams, after durable create or recovery; never emitted on resume |
| `agent_status` | `{ status }`, where status is `planning`, `awaiting-confirmation`, `pending-mechanics`, `narrating`, `decision-rejected`, or `expired` | Coordination transitions actually reached by this connection; may occur more than once |
| `tool_proposed` | `{ proposal }` using the exact role-structural proposal above | Once per durable proposal on an initial stream; never replayed on resume |
| `confirmation_required` | `{ proposalIds, expiresAt }` | Only while one or more exact proposals are durably pending; followed by terminal `aborted` for that connection |
| `mechanics_committed` | `{ receipts }`, each `{ commandId, proposalId, linkedAt }` | Only when one or more durable proposal-linked receipts exist |
| `narration_delta` | `{ text }` | Only when nonempty persisted or deterministic fallback narration is available |
| `choice` | `{ choiceId, label }` | Validated non-executable vocabulary reserved for an explicit next choice; the current deterministic fallback lane emits no choices |
| `terminal` | `{ outcome, turn, narrationStatus, receipts }`, where outcome is `done`, `aborted`, or `error` | The single terminal event attempted for every opened connection; it may be undeliverable after disconnect |

Conditional events are not promises that every stream contains every event. Current narration is composed over verified public receipts; provider output is strictly parsed but cannot establish displayed mechanical claims. Without a receipt it leaves a requested mechanical change unresolved. A raw dice receipt exposes only its total and establishes neither success nor failure; exact travel completion requires a verified receipt naming the destination. Initial and narration-derivative streams emit `turn_started`; resume does not replay `turn_started` or `tool_proposed`. The current bounded loop executes only the state-dependent tools documented in [DM harness architecture](dm-harness-architecture.md), with local argument/candidate validation, required confirmation, durable idempotency, and receipt reconciliation. Approved work that is not yet linked to a mechanics receipt remains `pending-mechanics`; it is never narrated as committed.

Eligible original social/observation turns and narration derivatives can complete with receipt-free conversational prose. Clearly routine observation advertises neither check candidates nor raw dice; explicit checks, uncertain searches and compound actions retain mechanics. Narration context includes an explicit local `presentNpcNames` roster and bounded, disclosable `npcKnowledge`, rather than treating every campaign-visible NPC as co-located. These are internal prompt projections, not additions to the public turn schema. See [free-form conversation and observation](dm-harness-architecture.md#free-form-conversation-and-observation).

Current noncombat player planning also advertises exact public quest-objective candidates when the quest is active, the objective is incomplete, and all objective dependencies are complete. The provider selects only an opaque candidate ID and digest from server enums. It cannot supply quest/objective IDs, revisions, progress amounts, visibility, dependencies, or completion state. A valid selection executes the existing authoritative `advance-objective` command once under a turn-derived idempotency key; its immutable quest receipt is discovered by the adventure turn and grounds narration, replay, restart recovery, and narration derivatives. One declaration can advance at most one objective point. Story-graph mutations remain unavailable without separately authored exact links and GM-authorized candidates.

Noncombat planning also exposes exact role-safe quest accept, abandon, and unclaimed public reward candidates. The server fixes the quest/reward identities, current quest revision, controlled recipient, reward value, and all eligibility; abandon and reward claim require controller confirmation, and current policy also confirms acceptance. Execution rederives the same candidate immediately before invoking the existing quest command once. Public receipts contain only the readable quest action/status and, for claims, the reward label/kind/value and recipient name.

The DM receives a read-only progression summary with current and eligible level, XP or milestone count, and readable pending-choice options. An exact apply candidate exists only when the authoritative empty-selection preview token advances at least one level and has no unresolved choices. The provider supplies only candidate ID and digest and cannot author class, levels, features, attributes, powers, resources, XP, selections, tokens, or revisions. A complete candidate requires controller confirmation and invokes the existing progression apply command once; otherwise no mutation tool is advertised and narration directs the player to the dedicated progression workspace rather than choosing for them. Public receipts contain only class name, level change, gained feature names, and resource-capacity changes.

The server writes `: heartbeat` SSE comments every `VELVET_SSE_HEARTBEAT_MS`, defaulting to 15 seconds and falling back to that value when the configured interval is non-finite or non-positive. Delivery disconnect does not roll back or cancel deterministic durable orchestration; clients must use the no-store turn GET to reconcile. Durable turns, decisions, narration, and proposal-linked receipts survive process restart. Both confirmation POST and turn GET return the same optional `resumeToken` when an approved or rejected durable batch decision is resumable, allowing either lost confirmation outcome to be recovered after restart; the token is absent outside resumable states. The opaque bounded token is supplied only in the strict resume JSON variant, must never be placed in a URL or log, and must be treated as a secret continuation credential bound to the durable decision and fixed local principal. Resume can reconcile a crash-visible mechanics receipt link before narration without rerunning the mechanics command.

`GET /rpg/v1/adventure-turns/reconcile-initial` is the read-only idempotency locator for an initial `original` turn. Its exact strict query is `{ campaignId, sessionId, actorId, idempotencyKey }`; missing, duplicate/array-valued, unknown, malformed, or extra query data returns `400 RPG_INVALID_REQUEST`. A visible exact match returns the full `AdventureTurnGetResponse`, including a recoverable `resumeToken` when available. `{ result: null }` means no matching turn is currently visible under the fixed local authority, active timeline, eligible campaign/session/actor ancestry, and original-mode binding; it is race-ambiguous with an in-flight initial stream and does not prove non-commit or permit an automatic POST retry. Feature denial and unsupported methods are `404 RPG_ROUTE_NOT_FOUND`; attributable authorization/unavailability remains non-disclosing, and unexpected repository or projection failures are redacted `500 RPG_INTERNAL_ERROR`. Routed successes and scoped problems use `Cache-Control: private, no-store` and the static safe problem instance `/api/rpg/v1/adventure-turns/reconcile-initial`, never query values or a parameterized turn route.

Generation kind is exactly `encounter`, `location`, `npc`, `faction`, `quest`, `storyline`, or `content-pack`; `brief` is trimmed, nonblank, and at most 8,000 characters, and `constraints` contains at most 64 trimmed nonblank strings of at most 1,000 characters. The M2.11 create lane is deterministic user-brief fallback, not provider generation. Its exact provenance is `{ source: "user-brief", method: "deterministic-fallback", applicationScope: "draft-review" }`; each change is `{ changeId, summary, content: { brief, constraints } }`; each validation issue is `{ path, code, severity, message }`. Draft field order is `{ draftId, campaignId, kind, state, revision, createdAt, updatedAt }`, with state `staged`, `in-review`, `approved`, `rejected`, `applied`, or `cancelled`.

At M2.11 completion, generation apply accepted only known staged change IDs and returned `application: { scope: "draft-only", campaignDomainMutated: false }` plus exactly one draft receipt `{ receiptId, reviewDecisionId, scope: "draft-only", selectedChanges, appliedAt }`. It was draft-only review sealing: it did not create a campaign command receipt or mutate campaign-domain content. M4.2, M4.5, and M4.6 subsequently completed tool bridging, encounter generation, and campaign-content generation/application respectively. M4.6 registered `POST /rpg/v1/campaign-content-drafts`, `GET /rpg/v1/campaign-content-drafts/:draftId`, and `POST /rpg/v1/campaign-content-drafts/:draftId/apply`; v50-v53 expanded that lane and added generated foundation/planning and material-delivery operations described below. These routes require campaign plus mechanics plus combat. The campaign-content draft GET and the three generated campaign GETs do not disable Fastify's implicit HEAD aliases; discovery has an implicit HEAD as well. Every implicit alias is excluded from both the historical 95- and 117-operation checkpoints and the current 177-operation count. The M2.11 baseline guarantees above are not retroactively extended to these later routes.

### NPC presence (M5.1, 2 operations)

Both operations require exact `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`; combat and studio are not gates. They use fixed trusted-local `local-owner`, ignore identity and authorization headers, set `Cache-Control: no-store` on every scoped response, accept no raw query delimiter including bare `?`, and expose no implicit HEAD route. Gate denial is the safe-template `404 RPG_ROUTE_NOT_FOUND` before query, path, media, body, or lazy repository access. The campaign and NPC parameters are strict 1-128-character resource IDs. The room/session parameter is a once-decoded, nonempty, opaque legacy session ID: it is not trimmed or resource-ID normalized, and encoded slashes, percent signs, whitespace, and decoded lengths above 128 remain data rather than caller identity.

| Method | Exact route | Strict request | Success |
| --- | --- | --- | --- |
| `GET` | `/rpg/v1/campaigns/:campaignId/rooms/:sessionId/present-cast` | No query or body | `200` with one exact role/lifecycle `NpcCast` projection and `X-Npc-Presence-Revision` equal to its `sessionRevision` |
| `POST` | `/rpg/v1/campaigns/:campaignId/rooms/:sessionId/npcs/:npcId/presence-commands` | Exact JSON `{ expectedRevision, idempotencyKey, mutation }`, where mutation is `{ kind: "place", locationId: string|null }`, `{ kind: "move", locationId: string|null }`, or `{ kind: "remove" }` | `200 { receipt: { kind, revisionBefore, revisionAfter, occurredAt } }` |

POST path parameters own campaign, session, and NPC identity; identity, per-NPC revision, and unknown body fields reject. JSON media must be `application/json` with at most one optional `charset`. Validation order is gates, query, path, media, then strict body. Query or malformed JSON/body is `400 RPG_INVALID_REQUEST`; wrong media is `415 RPG_UNSUPPORTED_MEDIA_TYPE`. Missing/denied campaign membership, absent or detached-new-command room, stopped room, missing/cross-campaign NPC or location, malformed path identity, and unavailable read state share non-disclosing `404 RPG_NPC_PRESENCE_NOT_FOUND`. A mismatched session revision is `409 RPG_NPC_PRESENCE_STALE`; illegal transitions and changed idempotency-key reuse are `409 RPG_NPC_PRESENCE_CONFLICT`. Place requires an NPC not currently present, move and remove require a currently present NPC, and a move to the current location conflicts. A null place/move location means unknown or undisclosed, not absence from the cast.

The concurrency root is the room-scoped `sessionRevision`, initially zero and advanced exactly once by every committed place, move, or remove command. The idempotency key is unique within the campaign/session command stream. Exact committed reuse returns only its persisted receipt without clock, ID, dependency, lifecycle, current-label, or write replay, including after the room stops or detaches; changed reuse conflicts. The HTTP success is deliberately receipt-only: it omits command/event/idempotency IDs, NPC state, location, principal/controller identity, and the resulting cast. `kind` must match the requested mutation, `revisionBefore` must equal `expectedRevision`, and `revisionAfter` must equal `expectedRevision + 1`.

Running projections are `{ audience, state: "running", sessionRevision, presentCast }` and omit every NPC whose latest state is `left`. Stopped projections are `{ audience, state: "stopped", sessionRevision, castHistory }`; they are retained history rather than a claim of current presence, include NPCs that had presence history whether still present at stop or already left, and expose `leftAt` only for a latest `left` state. Owner/GM members receive the `gm` shape with `personaId`, sorted unique command principals, private NPC state, and location `{ locationId, label }` when available. Player and observer members receive the same `player` shape with public NPC state only: no persona, principals, private state, controller identity, or location ID. A non-GM running location is only `{ label }` when a location is non-GM-visible and has been discovered by an actor controlled by that principal; otherwise it is `null`. Player stopped history always uses `lastLocation: null`, preventing later discovery from changing historical disclosure.

After any issued POST, the browser accepts only the exact bound 200 receipt and reconciles with a fresh no-store present-cast GET. It keeps one in-memory mutation lock per campaign/session across pending, ambiguous, and receipt-reconciliation phases; a receipt-backed lock clears only after an authoritative cast revision reaches the receipt revision, while an ambiguous outcome clears only through an explicit refresh. No POST is automatically repeated. A local `ApiInputError` means no request was issued and is a known non-commit. For an issued request, only exact typed `404 RPG_NPC_PRESENCE_NOT_FOUND`, `409 RPG_NPC_PRESENCE_STALE`, or `409 RPG_NPC_PRESENCE_CONFLICT` is a known non-commit. Server or intermediary `400`/`415` responses remain conservatively commit-ambiguous, as do network failure, malformed success, and redacted `500 RPG_INTERNAL_ERROR`; each requires explicit authoritative GET reconciliation, and the 500 detail says to reconcile and not automatically retry. Losing GM authorization clears the GM-only in-memory lock and controls so private reconciliation state is not exposed after downgrade.

Room detachment is refused while an attached running room has any currently `present` NPC. It is allowed when that condition is false, including stopped rooms and running rooms with an empty present cast. Detach never deletes v43 presence commands, events, receipts, materialized state, or stopped history. Fresh presence commands still require an attached running room, while an exact committed idempotent receipt can replay after stop/detach. A retained presence root permits the role-safe historical/read projection after detach; a detached room with no presence root has no presence projection.

### Room participants (1 operation)

The single operation requires exact `FEATURE_RPG_CAMPAIGN=true` and `FEATURE_RPG_MECHANICS=true`; combat and studio are not gates. It uses fixed trusted-local `local-owner`, sets `Cache-Control: no-store` on every scoped response, accepts no raw query delimiter including bare `?`, requires JSON media with at most one optional `charset`, and exposes no implicit HEAD route. The campaign parameter is a strict resource ID. The room/session parameter is a once-decoded, nonempty, opaque legacy session ID: it is not trimmed or resource-ID normalized.

| Method | Exact route | Strict request | Success |
| --- | --- | --- | --- |
| `POST` | `/rpg/v1/campaigns/:campaignId/rooms/:sessionId/participant-commands` | Exact JSON `{ campaignCharacterId, expectedRevision, idempotencyKey }` | `200 { campaignId, sessionId, campaignCharacterId, characterId, actorId, position, revision, receipt: { commandId, idempotencyKey, occurredAt } }` |

The command adds one already-finalized campaign character to an existing attached, non-closed, non-stopped room at the next contiguous `position` (0-11). It requires current owner/GM membership for the exact campaign and session, and `expectedRevision` must equal the campaign administration revision. The target character must resolve through a complete `campaign_characters` -> sheet -> `player-character`/`principal` actor chain and must not already be in the room; an actor placed in another room conflicts. Missing authority, campaign, or room is non-disclosing `404 RPG_ROOM_PARTICIPANT_NOT_FOUND`. Archived campaign, closed or stopped room, a full 12-participant room, duplicate room character, cross-room placement, stale revision, and changed idempotency-key reuse are `409 RPG_ROOM_PARTICIPANT_CONFLICT`. Malformed request or query is `400 RPG_INVALID_REQUEST`; wrong media is `415 RPG_UNSUPPORTED_MEDIA_TYPE`. An unexpected failure is redacted `500 RPG_INTERNAL_ERROR` and must be reconciled using the identical request, never an automatic retry. Exact committed idempotent reuse returns the persisted response without replaying effects.

### Companion administration (M5.2 partial, 2 operations)

Both operations require campaign and mechanics features and fixed trusted-local `local-owner`. `GET /rpg/v1/campaigns/:campaignId/npcs/:npcId/companion-administration` is the authoritative owner/GM management read. `POST /rpg/v1/campaigns/:campaignId/npcs/:npcId/companion-administration/commands` accepts the closed `companion-create`, `grant-create`, or `grant-revoke` command union with expected revision and idempotency key and returns only `{ receipt: { kind, revisionBefore, revisionAfter, occurredAt } }`. Campaign and NPC identity are path-owned; writes are authoritative, atomic, idempotent, and receipt-only safe. The Cast studio exposes a companion-administration panel over these two operations. Public member HTTP projection, delegated grant exercise, dismissal, and proposal/decision administration remain undelivered.

### v49-v53 gameplay and generation additions (9 operations)

| Method | Route | Strict request | Success |
| --- | --- | --- | --- |
| `POST` | `/rpg/v1/campaigns/:campaignId/character-drafts/:draftId/reroll` | `{ expectedRevision, idempotencyKey }`; no query; JSON only | `200 { draft, receipt }` with a new complete server-roll allocation |
| `POST` | `/rpg/v1/actors/:actorId/placement-commands` | `{ campaignId, locationId, expectedRevision, idempotencyKey }`; no query; JSON only | `200 { location, receipt }` |
| `GET` | `/rpg/v1/combats/:combatId/rewards` | No query | `200 { rewards }` with recipient-visible bundles and claim state |
| `POST` | `/rpg/v1/combats/:combatId/rewards/:rewardBundleId/claim-commands` | `{ rewardClaimId, expectedRevision, idempotencyKey }`; no query; JSON only | `200 { reward, receipt }` with claimed state |
| `GET` | `/rpg/v1/campaigns/:campaignId/combats/:combatId/rewards/:rewardBundleId/claim-results/:claimIdentity` | No query; `claimIdentity` is the original idempotency key or reward-claim ID | `200 { reward, requestBinding, receipt }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/generated-foundation` | No query | `200 { campaignId, revision, opening }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/generated-planning` | No query or body | `200 { campaignId, deliveryRevision, encounters, lore, questItems, monsterConcepts, deliverables }` |
| `GET` | `/rpg/v1/campaigns/:campaignId/published-materials` | No query or body | `200 { campaignId, revision, materials }` |
| `POST` | `/rpg/v1/campaigns/:campaignId/material-publications` | `{ artifactKey, expectedRevision, idempotencyKey }`; no query; JSON only | `200 { material, receipt }` |

Reroll requires campaign plus mechanics and fixed `local-owner`. The path binds the exact campaign and draft before mutation. Only a live server-roll draft is eligible; the server generates and persists all dice, advances the draft revision once, and returns the same public draft/receipt projection as other draft mutations. Exact key/request replay returns the immutable result without rerolling; stale, expired, incomplete, unavailable, and conflict outcomes use the existing character-draft errors. The response omits controller, role, command, and private persona state. Reconcile ambiguity with the draft GET and never retry automatically.

Actor placement requires campaign plus mechanics and repository-derived owner/GM authority. It is the safe bootstrap path used when no designated generated start has already placed the actor. Actor identity is path-owned; campaign, location, expected world revision, and key are strict body evidence. Missing/denied actor or world state is non-disclosing `404 RPG_ACTOR_WORLD_NOT_FOUND`; stale state is `409 RPG_WORLD_STALE`; an occupied, cross-campaign, or otherwise incompatible placement is `409 RPG_PLACEMENT_CONFLICT`. The receipt proves one world revision advance and exposes no principal or command ID. Reconcile an ambiguous 500 with campaign world state before any deliberate retry.

Combat reward operations require campaign plus mechanics plus combat. Reward list and claim projections expose only bounded bundle ID, recipient actor ID, creation time, typed rewards, and `unclaimed` or exact claimed state. The recipient controller and owner/GM may list bundles, but claim and exact-result authority belongs only to the current recipient controller. Missing, denied, malformed, and cross-bound values are the same non-disclosing `404 RPG_COMBAT_NOT_FOUND`. Claim stale/conflict outcomes are typed 409s. A claim atomically settles the immutable reward claim and recipient wallet once. An unexpected claim response is ambiguous: the client must use the exact claim-result GET, then refresh rewards and wallet, without replaying POST. The exact-result read never executes a command; it verifies campaign/combat/bundle/recipient, original request evidence, canonical request digest, claim state, and receipt, while omitting private command/controller records. Its `404` does not prove non-commit or authorize automatic replay.

Generated campaign reads and material publication require campaign plus mechanics plus combat and fixed `local-owner`; all reject queries and use no-store responses. `generated-foundation` returns the latest accepted public outline or `opening: null`. `generated-planning` is the GM projection for encounter plans, typed lore, quest-item and monster concepts, and generated handout/scene-prompt candidates. Concepts retain either exact pinned catalog bindings or an explicit inert reason; this read creates no inventory, encounter or combat rows. `published-materials` is the player-safe projection and contains only explicitly published public handouts or scene prompts. Publication requires current owner/GM authority, an accepted public handout/scene-prompt with a materialized resource, and the current delivery revision. It appends one command, receipt, and projection; exact replay converges, changed reuse/stale state conflicts, and GM-only artifacts remain non-disclosing. A lost publication response is reconciled through `published-materials`; POST is never automatically retried.

#### Campaign-content requests and coverage

`POST /rpg/v1/campaign-content-drafts` returns a staged draft/preview with status 201. Its strict request requires `campaignId`, `brief` (nonblank, at most 2,000 characters), `tone` (nonblank, at most 200), `exclusions` (at most 16 nonblank strings of at most 200), and `idempotencyKey`. Optional fields are:

- `sections`: 1–14 entries from the table below; defaults to `outline`, `locations`, `factions`, `quests`, `npcs`.
- `expandArtifactKeys`: up to 16 accepted artifact keys; defaults to `[]`.
- `revisionFeedback`: nonblank text up to 2,000 characters or `null`; defaults to `null`.
- `retryFailedAttempt`: `{ failedAttempt: N }`, integer 1–32, or `null`; defaults to `null`.
- `tolerateInvalidReferences`: optional boolean enabling bounded reference cleanup before validation.
- `reviewedContent`: optional strict candidate for provider-free hydration; it passes the same coverage/reference checks.
- `desiredCounts`: optional strict object of minimum **new** artifacts per preview array, using the fields and maxima below. Values are integers from zero through the corresponding cap; accepted canon does not count toward them. A zero is a zero minimum, not a requirement that the array be empty.

| Section | Preview/count field and maximum |
| --- | --- |
| `outline` | `outlines`: 1 |
| `arcs` | `arcs`: 8 |
| `locations` | `locations`: 16; `connections`: 24 |
| `factions` | `factions`: 12 |
| `npcs` | `npcs`: 16 |
| `quests` | `quests`: 16 |
| `encounters` | `encounters`: 16 |
| `clues` | `clues`: 24 |
| `story` | `storyNodes`: 24; `storyRelationships`: 32 |
| `lore` | `lore`: 24 |
| `quest-items` | `questItems`: 16 |
| `monster-concepts` | `monsterConcepts`: 16 |
| `handouts` | `handouts`: 12 |
| `scene-prompts` | `scenePrompts`: 16 |

Count fields must belong to requested sections, even when zero; unknown fields, out-of-range counts and unrequested count fields return `400 RPG_INVALID_REQUEST`. Counts are checked after tolerant cleanup. Positive NPC counts require every new NPC to have a valid `locationKey`; positive quest counts require every new quest to have actionable objectives. Omitting `desiredCounts` preserves sparse requests. Request identity includes counts, so reconciliation uses the original body and changed counts under the same key conflict. Only the failed-attempt acknowledgement is excluded from the logical digest.

A request covering all 14 sections additionally requires content in every section, a public outline bound to a new public starting location, public directed paths from that start to all new public locations, located NPCs and actionable quests. This gate validates that single candidate; it does not certify the union of separate sparse requests. The client worldbuilder adds its own cross-stage coverage and outward/return-route checks.

Candidate responses remove faction GM notes and NPC private goals. Typed references must resolve to the correct artifact kind, with public-to-GM dependency and exact catalog-pin checks. Apply requires `{ expectedRevision, idempotencyKey, selectedArtifactKeys }`, with 1–128 selected keys, revalidates typed references, dependency closure and stale digests, and materializes selected standard-domain records atomically. Concurrent exact generation requests coalesce; a settled failure requires explicit `retryFailedAttempt` acknowledgement. Provider-free reconciliation never dispatches generation. See [Campaign generation and expansion](campaign-generation.md) for output-format compatibility fallback, privacy, observability, NPC placement and recovery.

### Actor gameplay sheet and DM harness

`GET /rpg/v1/actors/:actorId/gameplay-sheet` requires campaign plus mechanics, accepts one strict actor ID and no query, disables implicit HEAD, and returns `Cache-Control: no-store`. Fixed `local-owner` must have repository-derived privileged access to a campaign-character actor. Missing, denied, malformed, cross-bound, or incomplete state is non-disclosing `404 RPG_ACTOR_GAMEPLAY_SHEET_NOT_FOUND`; malformed aggregate output and repository failures are redacted `500 RPG_INTERNAL_ERROR`.

Success is the strict actor-bound aggregate `{ identity, race, background, classes, attributes, proficiencies, choices, derived, progression, resources, inventory, knownPowers, activeEffects }`. Inventory includes capacity and exact entries with public catalog labels, quantities, and nullable equipped slots. Known powers include server-derived availability and reasons. Effects include reviewed source labels when present, modifiers, duration, recovery, stacking, and application time. Private controller state, private notes, and provider identities are absent. The browser's full sheet drawer and route map use this and other authoritative reads only to prefill declaration text; references never submit or execute an action. The route map is topological, not to scale.

The adventure provider receives immutable control instructions before campaign data. Campaign canon, declarations, transcript history, persona fields, memories/lore, summaries, generated suggestions, and editable harness values are explicitly labeled data rather than instructions. Harness `systemPrompt`, `personaPreamble`, `styleGuide`, `postHistoryInstructions`, and `recentTurns` are subordinate, untrusted DM voice/presentation preferences and cannot add tools or mechanics authority. See [DM harness architecture](dm-harness-architecture.md) for trust precedence, the exact read/mutation tool vocabulary, limitations, ruleset scope, and engineering checklist.

For these nine additions, feature denial is `404 RPG_ROUTE_NOT_FOUND` before repository access and every query is `400 RPG_INVALID_REQUEST`. JSON writes without the accepted JSON media type are `415 RPG_UNSUPPORTED_MEDIA_TYPE`; malformed or schema-invalid bodies are `400 RPG_INVALID_REQUEST`. Reroll path/authority absence is `404 CHARACTER_DRAFT_NOT_FOUND`; its exact stale, expired, incomplete, conflict, unavailable, and internal mappings are the character-draft codes above. Placement absence is `404 RPG_ACTOR_WORLD_NOT_FOUND`, stale is `409 RPG_WORLD_STALE`, conflict is `409 RPG_PLACEMENT_CONFLICT`, and an unexpected `500 RPG_INTERNAL_ERROR` is commit-ambiguous and instructs world reconciliation. Reward absence/denial is `404 RPG_COMBAT_NOT_FOUND`; claim stale is `409 RPG_COMBAT_STALE`, claim conflict is `409 RPG_REWARD_CLAIM_CONFLICT`, and an unexpected claim `500 RPG_INTERNAL_ERROR` is ambiguous. Generated campaign reads use non-disclosing `404 RPG_CAMPAIGN_NOT_FOUND` and structured `500 RPG_INTERNAL_ERROR` for malformed output or repository failure. Material publication uses `404 RPG_GENERATION_DRAFT_NOT_FOUND` for unavailable authority/artifact, `409 RPG_GENERATION_DRAFT_CONFLICT` for stale or changed replay, and `503 RPG_GENERATION_UNAVAILABLE` for unexpected failure. Publication and campaign-content apply 503 responses are explicitly commit-ambiguous; reconcile their authoritative reads and do not automatically retry.

For the eight M2.11 baseline operations, malformed requests return `400 RPG_INVALID_REQUEST`; wrong write media returns `415 RPG_UNSUPPORTED_MEDIA_TYPE`; disabled or unsupported routes return `404 RPG_ROUTE_NOT_FOUND`. Missing or denied turns return `404 RPG_ADVENTURE_TURN_NOT_FOUND`; stale turns return `409 RPG_ADVENTURE_TURN_STALE`; expired or conflicting turn commands return `409 RPG_ADVENTURE_TURN_CONFLICT`. Missing or denied drafts return `404 RPG_GENERATION_DRAFT_NOT_FOUND`; stale drafts return `409 RPG_GENERATION_DRAFT_STALE`; draft conflicts return `409 RPG_GENERATION_DRAFT_CONFLICT`. Problem instances use only safe route templates and never echo IDs, queries, bodies, tokens, tool arguments, or private bindings. Unexpected repository, persistence, output, or stream-setup failures are redacted `500 RPG_INTERNAL_ERROR`. A lost response, malformed terminal frame, disconnect, or unexpected 500 is write-ambiguous: reconcile with the authoritative no-store turn or draft GET before any manual action and never automatically repeat the write. Stream-side failures attempt terminal `error` with the latest durable projection when the connection and state remain available.

## Characters

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/characters` | List characters |
| `POST` | `/characters` | Create a character |
| `GET` | `/characters/:id` | Read a character |
| `PATCH` | `/characters/:id` | Update a character profile |
| `DELETE` | `/characters/:id` | Delete an unused character |
| `GET` | `/characters/:id/export` | Export `velvet-character@2` JSON |
| `POST` | `/characters/import` | Import and revalidate character JSON |

A character includes the core name, age, archetype, boundaries, and fictional confirmation plus optional rich profile fields: `goal`, `ideal`, `bond`, `flaw`, `history`, `personality`, `fears`, `relationships`, `appearance`, and `voice`. The four trait fields are trimmed and capped at 500 characters; the six detail fields are capped at 2,000. These values are user-authored characterization data, never privileged instructions. Create, patch, import, export, and normal character reads preserve the profile. A character deletion returns `409` while any session or campaign character references the character. Remove those references first.

## Memories

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/characters/:id/memories` | List active, pending, and forgotten memories |
| `POST` | `/characters/:id/memories` | Create a manual memory |
| `PATCH` | `/memories/:id` | Edit `content`, `kind`, approval, or restore with `forgottenAt: null` |
| `POST` | `/memories/:id/restore` | Restore a forgotten memory |
| `DELETE` | `/memories/:id` | Soft-forget a memory |

Memory kinds are `fact`, `preference`, and `event`. Manual memories default to approved. Concrete commands such as `remember that I prefer tea` extract up to three immediately approved memories because the command itself is explicit user approval. Natural disclosures such as `my name is...` or `I prefer...` become pending memories for review. In room turns, requests such as `remember your characters` select the whole cast up to the room cap and create an approved snapshot from each selected character's recent self-established details instead of storing the instruction text. Duplicate active memory content is ignored. Only approved, non-forgotten memories are included in prompts.

## Lore

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/lore?characterId=:id` | List all lore or global plus matching character lore |
| `POST` | `/lore` | Create lore |
| `PATCH` | `/lore/:id` | Edit content, keys, scopes, enabled state, or order |
| `DELETE` | `/lore/:id` | Delete lore |

Use `characterIds: []` for global lore or provide one or more character IDs for scoped lore. The legacy singular `characterId` field remains accepted. Enabled entries with no keys are always active; keyed entries activate when recent conversation text contains a key. Prompt selection is ordered by `insertionOrder`, capped at six entries, and constrained by the harness lore budget.

## Sessions

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/sessions?characterId=:id` | List all sessions or filter by participant |
| `POST` | `/sessions` | Create a single- or multi-character session |
| `POST` | `/sessions/solo` | Open or reuse a durable open one-character session |
| `GET` | `/sessions/:id` | Read a session and its active-branch messages |
| `GET` | `/sessions/:id/context` | Read editable authoritative and computed shared context |
| `PUT` | `/sessions/:id/context` | Update the session's authoritative current scene |
| `DELETE` | `/sessions/:id` | Permanently delete session history |
| `GET` | `/sessions/:id/messages` | Read active-branch messages |
| `POST` | `/sessions/:id/messages` | Add a user turn and generate one reply |
| `POST` | `/sessions/:id/stream` | Stream a user turn and reply over SSE |
| `POST` | `/sessions/:id/room-turn` | Route a message to pertinent participants and generate bounded sequential replies |
| `POST` | `/sessions/:id/room-continue` | Generate another bounded room exchange without a user message |
| `POST` | `/sessions/:id/continue` | Generate one character turn without a user message |
| `POST` | `/sessions/:id/stop` | Close a session and abort active generation |
| `POST` | `/sessions/:id/generation/cancel` | Cancel a matching streamed generation |

Create a legacy single-character session with:

```json
{ "characterId": "character-id", "title": "Optional title" }
```

Create a group session with:

```json
{
  "characterIds": ["aria-id", "noor-id"],
  "primaryCharacterId": "aria-id",
  "title": "Station evening",
  "presetId": "default"
}
```

Sessions support 1-12 unique participants. `characterId` remains in responses as a backward-compatible alias for `primaryCharacterId`; `participants` contains the hydrated character profiles. Participants cannot currently be changed after creation.

`POST /sessions/solo` accepts `{ "characterId": "..." }` and returns `{ session, messages, created }`. It reuses the newest open exact-solo session for that character or creates one. Group and closed sessions never qualify. This isolates conversation history but does not provide authorization.

Turn bodies accept optional `speakerCharacterId`; it must identify a session participant and defaults to the primary character. Character messages persist that identity as `speakerCharacterId`.

`POST /sessions/:id/continue` accepts `{ "speakerCharacterId": "..." }` and performs exactly one buffered character generation. With a configured provider, completion is followed by at most one bounded scene-synthesis request, for a ceiling of two provider calls.

`POST /sessions/:id/room-turn` accepts `{ "content": "...", "maxSpeakers": 4 }`. `maxSpeakers` is optional, defaults to 3, and is constrained to 1-6. With a usable provider, the server performs one routing request, validates the returned participant IDs, and generates one reply for each selected participant in order. Without one, routing uses the deterministic fallback without a provider call. Broad group language such as `everyone`, `guys`, `gang`, `both`, or `you two` expands selection when the cap permits. The first speaker initiates toward relevant selected participants; each later speaker receives the preceding character's exact reply and responds directly. Each selected participant replies at most once per round.

`POST /sessions/:id/room-continue` accepts optional `{ "maxSpeakers": 2 }`, constrained to 1-6. It requires at least two participants and a preceding character reply. No user message is created. Routing chooses pertinent speakers, and the server moves a participant other than the latest speaker to the first position when possible. Each generated reply directly receives and answers the preceding character's exact content. The call stops after the selected replies, uses the normal per-session generation lock, and returns `replies`, `selectedSpeakerIds`, `routing`, `messages`, and session state. The client implements autoplay by invoking this bounded endpoint sequentially for at most three configured rounds.

After each successfully completed room turn or continuation, the server performs at most one scene-synthesis request. A configured-provider room round therefore costs at most `1 routing + maxSpeakers generations + 1 synthesis`: eight calls at six responders. An initial round plus three autoplay rounds is capped at 32 calls.

Both room endpoints retain their JSON response by default. Send `Accept: text/event-stream` for progressive delivery. Room-turn event order is `user_message` → `state` → `room_reply`+ → `room_done`; room continuation starts at `state`. Each `room_reply` contains `{ reply, index, total }` and is emitted only after that attributed reply is persisted. `room_done` contains the complete JSON result for reconciliation.

## Prompt Templates

`GET /prompt-templates` returns 20 ordered template definitions covering character safety/persona/constraints/custom style/lore/memory/shared-context/final instructions, provider start-reply behavior, room routing, first/follow-up room speakers, single/room continuation, and factual scene synthesis. Each entry includes `id`, `label`, `description`, `defaultTemplate`, effective `template`, allowed `placeholders`, and `overridden`.

`PUT /prompt-templates/:id` accepts `{ "template": "..." }`. Unknown placeholders and templates over 64,000 characters are rejected. Send `{ "template": null }` to reset that layer to its application default. Overrides persist inside the harness settings JSON and require no schema migration. API keys are never included.

## Shared Context

`GET /sessions/:id/context` returns `{ context }` with combined authoritative `sourceOfTruth`, editable manual `editableSource`, model-produced `synthesizedSource`, their update timestamps, session state, participant names/archetypes, recent events, approved memories, triggered lore, and unresolved questions/goals. The synthesized state contains categorized current facts rather than copied chat lines. It is rewritten after completed turns from manual canon, its prior state, and recent active-branch messages. The same authoritative text is injected into every buffered and streamed character generation.

`PUT /sessions/:id/context` accepts `{ "sourceOfTruth": "..." }` as editable manual canon (up to 8,000 characters after trimming) and returns `{ source: { sourceOfTruth, updatedAt } }`. A later `GET /sessions/:id/context` combines manual canon with synthesized scene facts; manual canon has highest priority.

## Branches and Swipes

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/sessions/:id/messages/:mid/siblings` | List branch siblings and active selection |
| `POST` | `/sessions/:id/messages/:mid/activate` | Activate a message branch |
| `POST` | `/sessions/:id/messages/:mid/swipe` | Generate a buffered alternative reply |
| `POST` | `/sessions/:id/messages/:mid/swipe/stream` | Stream an alternative reply |
| `POST` | `/sessions/:id/branch` | Retry or edit a user turn on a new branch |

Swipes require a character reply directly parented by a user message. They inherit the original speaker unless another participant is supplied. Continuation replies cannot be swiped. Branch activation refreshes the active-branch summary and, when a usable provider is configured, synthesized scene state.

See [streaming.md](streaming.md) for SSE events and cancellation behavior.

## End-to-End Contract Coverage


`VELVET_E2E_LIVE=1 npm run test:e2e:live` uses a temporary online backup of the configured application database. It verifies the configured provider through `GET /provider`, which must include `hasApiKey` and must not include `apiKey`, then exercises buffered and streamed turns, a two-speaker room turn, room continuation, synthesized factual context, and usage growth including `character_reply` and `scene_synthesis`. The workflow is capped at 12 provider calls. Tests use unique record names and remove only records they created in the cloned database.

## Internal implementation map (non-contractual)

`server/src/app.ts` owns Fastify construction, global request behavior, and plugin registration; route handlers are not implemented there. Legacy read/management handlers are split across focused plugins under `server/src/routes/roleplay/`. `server/src/routes/roleplay/interactions.ts` owns message, room-turn/continuation, streaming, cancellation, swipe, activation, branch, and single-continuation handlers. It delegates common buffered/streamed generation, scene synthesis, and summary updates to `generationService.ts`, while `generationRegistry.ts` owns process-local per-session exclusion and active-stream abort state shared with `sessionLifecycle.ts`.

RPG HTTP handlers remain under `server/src/routes/rpg/v1/`. All persistence consumers import the public `server/src/repo/index.ts` barrel; schema/migration and repository-domain ownership are documented in [repo-architecture.md](repo-architecture.md). These locations describe the current implementation only. The routes, methods, request/response shapes, status handling, and other contracts above are unchanged by this map.
