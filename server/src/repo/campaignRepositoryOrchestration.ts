import { createHash } from "node:crypto";
import { createCampaignRecallReadRepository } from "./campaign/campaignRecallReadRepo.js";
import { createCampaignContextInspectionReadRepository } from "./campaign/campaignContextInspectionReadRepo.js";
import DatabaseDriver from "better-sqlite3";
import {
  addCampaignMembershipInputSchema,
  actorResourceNameSchema,
  actorResourceSchema,
  attachCampaignSessionInputSchema,
  campaignCharacterAttributeSchema,
  campaignCharacterClassSchema,
  campaignCharacterProficiencySchema,
  publicCampaignCharacterSummarySchema,
  publicCampaignActorSchema,
  campaignMembershipSchema,
  campaignRenameRequestSchema,
  campaignSessionAttachmentSchema,
  commandEnvelopeSchema,
  createCampaignInputSchema,
  detachCampaignSessionInputSchema,
  installContentPackInputSchema,
  MAX_CAMPAIGN_CHARACTER_PERSONAS,
  MAX_CAMPAIGN_CHARACTER_ROSTER,
  MAX_CAMPAIGN_CHARACTER_WORKSPACE_RESOURCES,
  MAX_CHARACTER_ATTRIBUTES,
  MAX_CHARACTER_CHOICES,
  MAX_CHARACTER_CLASSES,
  MAX_CHARACTER_PROFICIENCIES,
  setActorAttributePayloadSchema,
  renameCampaignInputSchema,
  resourceIdSchema,
  resolvedCharacterChoiceSchema,
  stagedEncounterGenerationSchema,
  stagedCampaignContentGenerationSchema,
  utcIsoTimestampSchema,
  type DraftMutationInput,
  type PublicCampaignCharacterSummary,
  type CampaignCharacterWorkspaceResponse,
  type CampaignRoomLinkingResponse,
  type ProgressionState,
} from "@velvet/contracts";
import path from "node:path";
import { evaluateDiceExpression, parseDiceExpression } from "../dice.js";
import {
  ORIGINAL_STARTER_MANIFEST,
  ORIGINAL_STARTER_PACK_ID,
  ORIGINAL_STARTER_PACK_VERSION,
  ORIGINAL_STARTER_RULES_PROFILE_ID,
} from "../content/originalStarterManifest.js";
import { MECHANICS_STARTER_CATALOG, MECHANICS_STARTER_RULES_PROFILE_ID } from "../content/mechanicsStarterCatalog.js";
import { SRD_5_1_STARTER_CATALOG } from "../content/srdStarterCatalog.js";
import { SRD_5_1_STARTER_RULES_PROFILE_ID } from "@velvet/contracts";
import { systemRuntime } from "../runtime.js";
import { LOCAL_OWNER_PRINCIPAL_ID } from "./shared.js";
import { createCharacterSync } from "./characterRepo.js";
import { createLoreEntrySync } from "./loreRepo.js";
import { openRepositoryDatabase, resolveDataDir } from "./db.js";
import { openRepositoryDatabaseForCorruptionTests } from "./db/connection.js";
import {
  createCampaignAdministrationRepository,
  type CampaignAdministrationRepository,
} from "./campaignAdministrationRepo.js";
import { createContentCatalogRepository, type ContentCatalogRepository } from "./contentCatalogRepo.js";
import { validateContentCatalog } from "./contentCatalog/index.js";
import {
  verifyCatalogVisibilityProjection,
  type PersistedCatalogVisibilityRow,
} from "./contentCatalog/catalogVisibility.js";
import { createCharacterBuilderRepository, type CharacterBuilderRepository } from "./characterBuilderRepo.js";
import {
  createCharacterProgressionRepository,
  type CharacterProgressionRepository,
} from "./characterProgressionRepo.js";
import { createActorResourceRepository, type ActorResourceRepository } from "./actorResourceRepo.js";
import { createInventoryRepository, type InventoryRepository } from "./inventoryRepo.js";
import { createEconomyRepository, type EconomyRepository } from "./economyRepo.js";
import { createRestRepository, type RestRepository } from "./restRepo.js";
import { createAttunementRepository, type AttunementRepository } from "./attunementRepo.js";
import { magicItemDefinitionFromCatalog } from "./encounter/magicItem/index.js";
import { createCheckRepository, type CheckRepository } from "./checkRepo.js";
import { createAdventureCheckRepository } from "./adventureCheckRepo.js";
import { createAdventureInventoryRepository } from "./adventureInventoryRepo.js";
import { createAdventureCommerceRepository } from "./adventureCommerceRepo.js";
import { createAdventurePowerRestRepository } from "./adventurePowerRestRepo.js";
import { createAdventureQuestProgressionRepository } from "./adventureQuestProgressionRepo.js";
import { createPowerRepository, type PowerRepository } from "./powerRepo.js";
import { createSpellcastingRepository } from "./spellcastingRepo.js";
import { createEffectRepository, type EffectRepository } from "./effectRepo.js";
import { createEncounterRepository, type EncounterRepository } from "./encounterRepo.js";
import { createWorldRepository, type WorldRepository } from "./worldRepo.js";
import { createCompanionRepository } from "./companionRepo.js";
import { createQuestRepository, type QuestRepository } from "./questRepo.js";
import { createStoryRepository } from "./storyRepo.js";
import { createAdventureTurnRepository } from "./adventureTurnRepo.js";
import { createCampaignDmRepository } from "./campaignDmRepo.js";
import { createExactCandidateProviderBridgeRepository, createExactCandidateRepository } from "./candidateRepo/index.js";
import { AdventureTurnConflictError } from "./adventureTurn/errors.js";
import {
  AgentObservationUnavailableError,
  createAgentObservationRepository,
} from "./observations/agentObservationRepo.js";
import { createAgentObservationReadRepository } from "./observations/agentObservationReadRepo.js";
import { createCampaignGenerationRepository } from "./campaignGenerationRepo.js";
import type { SceneOf } from "./worldState/worldEffects.js";
import { createFreeformTravelRepository } from "./freeform/freeformTravelRepo.js";
import { createFreeformNpcRepository } from "./freeform/freeformNpcRepo.js";
import { createFreeformLoreRepository } from "./freeform/freeformLoreRepo.js";
import { createFreeformQuestRepository } from "./freeform/freeformQuestRepo.js";
import { createFreeformRumorRepository } from "./freeform/freeformRumorRepo.js";
import { createFreeformShopRepository } from "./freeform/freeformShopRepo.js";
import { createFreeformEncounterRepository } from "./freeform/freeformEncounterRepo.js";
import { createFreeformFactionRepository } from "./freeform/freeformFactionRepo.js";
import {
  createCampaignRoomActivationReadinessInspector,
  createCampaignRoomActivationRepository,
} from "./campaignRoomActivationRepo.js";
import { createCampaignRoomParticipantRepository } from "./campaignRoomParticipantRepo.js";
import { createCampaignDmReadinessRepository } from "./campaignDmReadinessRepo.js";
import { createCampaignStartingLocationRepository } from "./campaignStartingLocationRepo.js";
import { createCampaignStartupRepository } from "./campaignStartupRepo.js";
import { createTacticalMapRepository } from "./tacticalMapRepo.js";
import { createCampaignAdministrationIntegrationRepository } from "./campaignAdministrationIntegrationRepo.js";
import {
  CampaignDiceCharacterConflict,
  createDiceRepository,
  type CampaignDiceVisibleCharacterBinding,
} from "./diceRepo.js";
export {
  CampaignDiceCharacterConflict,
  type CampaignDiceEvent,
  type CampaignDiceVisibleCharacterBinding,
} from "./diceRepo.js";
import { updateHarnessSettingsSync } from "./settingsRepo.js";
import {
  addConsentEventSync,
  getSessionSync,
  stopSessionSync,
  transitionSessionSync,
  updateSessionContextSourceSync,
} from "./sessionRepo.js";
import type { Clock, IdGenerator, RandomNumberGenerator } from "../runtime.js";
import type {
  CampaignCharacterRosterSnapshot,
  CampaignCharacterSheetSnapshot,
  CampaignCharacterWorkspaceSnapshot,
  CampaignEventPage,
  CampaignRoomLinkingSnapshot,
  OriginalStarterCampaignCharacterCreationResult,
  OriginalStarterSetupInspection,
  Repository,
  RepositoryDependencies,
  RepositoryUnitOfWork,
} from "./campaign/campaignTypes.js";
import type {
  DeterministicE2EFixtureDatabase,
  DeterministicE2EFixtures,
} from "./testing/deterministicE2EFixtureRepo.js";
export type {
  CampaignCharacterRosterSnapshot,
  CampaignCharacterSheetSnapshot,
  CampaignCharacterWorkspaceSnapshot,
  CampaignEventPage,
  CampaignRoomLinkingSnapshot,
  OriginalStarterCampaignCharacterCreationResult,
  OriginalStarterSetupInspection,
  Repository,
  RepositoryDependencies,
  RepositoryUnitOfWork,
} from "./campaign/index.js";

type SynchronousCallback<T> = (
  repository: RepositoryUnitOfWork,
) => T & (T extends PromiseLike<unknown> ? never : unknown);
import { createCampaignCoreRepository } from "./campaign/campaignCoreRepo.js";
import { createCampaignAccessRepository } from "./campaign/campaignAccessRepo.js";
import { createCampaignActorRepository } from "./campaign/campaignActorRepo.js";
import { createCampaignCharacterReadOperations } from "./campaign/campaignCharacterReadRepo.js";
import { createCampaignCharacterRosterOperations } from "./campaign/campaignCharacterRosterRepo.js";
import { createCampaignCharacterWriteRepository } from "./campaign/campaignCharacterWriteRepo.js";
import { createCampaignContentWriteRepository } from "./campaign/campaignContentWriteRepo.js";
import { createCampaignCommandRepository } from "./campaign/campaignCommandRepo.js";
import { createCampaignCommandWriteOperations } from "./campaign/campaignCommandWriteRepo.js";
import { createCampaignActorResourceRepository } from "./campaign/campaignActorResourceRepo.js";
import { createCampaignEventProjectionRepo } from "./campaign/campaignEventProjectionRepo.js";
import { createCampaignEventReadRepository } from "./campaign/campaignEventReadRepo.js";
import { createCampaignMembershipReadRepository } from "./campaign/campaignMembershipReadRepo.js";
import { createCampaignSessionAttachmentReadRepository } from "./campaign/campaignSessionAttachmentReadRepo.js";
import { createCampaignRoomLinkingSnapshotRepository } from "./campaign/campaignRoomLinkingSnapshotRepo.js";
import { createCampaignPlayReadRepository } from "./campaign/campaignPlayReadRepo.js";
import { createCampaignAgentContextReadRepository } from "./campaign/campaignAgentContextReadRepo.js";
import { createCampaignRoomSessionLifecycleRepository } from "./campaign/campaignRoomSessionLifecycleRepo.js";
import { createCampaignCharacterCreationOptionsRepository } from "./campaign/campaignCharacterCreationOptionsRepo.js";
import {
  getCampaignTimelineSync as getCampaignTimelineReadSync,
  listCampaignTimelinesSync as listCampaignTimelinesReadSync,
} from "./campaign/campaignTimelineReadRepo.js";
import { createCampaignCharacterWorkspaceRepository } from "./campaign/campaignCharacterWorkspaceRepo.js";
import { createCampaignCharacterSheetSnapshotRepository } from "./campaign/campaignCharacterSheetSnapshotRepo.js";
import { createActorGameplaySheetReadRepository } from "./campaign/actorGameplaySheetReadRepo.js";
import {
  createCampaignContentConfigurationReadRepository,
  getCampaignContentConfigurationReadSync,
} from "./campaign/campaignContentConfigurationReadRepo.js";
import { createCampaignDetailReadRepository } from "./campaign/campaignDetailReadRepo.js";
import { createCampaignContentSelectionReadRepository } from "./campaign/campaignContentSelectionReadRepo.js";
import { createCampaignContentDefinitionReadRepository } from "./campaign/campaignContentDefinitionReadRepo.js";
import { createCampaignLegacyCoreWriteRepository } from "./campaign/campaignLegacyCoreWriteRepo.js";
import {
  addCampaignMembershipSync as addCampaignMembershipCoreWriteSync,
  attachCampaignSessionSync as attachCampaignSessionCoreWriteSync,
  createCampaignSync as createCampaignCoreWriteSync,
  detachCampaignSessionSync as detachCampaignSessionCoreWriteSync,
  recordCompatibilityAdministrationAudit as recordCompatibilityAdministrationAuditCoreWrite,
  renameCampaignIfUnchangedSync as renameCampaignIfUnchangedCoreWriteSync,
  renameCampaignSync as renameCampaignCoreWriteSync,
} from "./campaign/campaignCoreWriteRepo.js";
import {
  CampaignCharacterCreationConflictError,
  CampaignCharacterCreationUnavailableError,
  CampaignCharacterPersonaUnavailableError,
  CampaignCreationAuthorizationError,
  CampaignCreationIdCollisionError,
  CampaignRenameStaleError,
  CampaignRenameUnavailableError,
  CampaignSessionAttachmentConflictError,
  CampaignSessionAttachmentSessionMissingError,
  CampaignSessionAttachmentUnavailableError,
} from "./campaign/campaignErrors.js";
export {
  CampaignCharacterCreationConflictError,
  CampaignCharacterCreationUnavailableError,
  CampaignCharacterPersonaUnavailableError,
  CampaignContentConfigurationAuthorizationError,
  CampaignContentConfigurationConflictError,
  CampaignCreationAuthorizationError,
  CampaignCreationIdCollisionError,
  CampaignRenameStaleError,
  CampaignRenameUnavailableError,
  CampaignSessionAttachmentConflictError,
  CampaignSessionAttachmentSessionMissingError,
  CampaignSessionAttachmentUnavailableError,
  ContentPackInstallationAuthorizationError,
  ContentPackInstallationConflictError,
} from "./campaign/index.js";
import { projectLegacyPersonaDisplayName } from "./campaign/legacyPersonaDisplayName.js";
import { createOriginalStarterSetupInspectionRepository } from "./campaign/originalStarterSetupInspectionRepo.js";
import {
  createCampaignGlobalContentReadRepository,
  CONTENT_PACK_PROJECTION,
  DEFINITION_ORDER,
  DEFINITION_PROJECTION,
  RULES_PROFILE_PROJECTION,
} from "./campaign/campaignGlobalContentReadRepo.js";
import { sameMetadata, toContentPack, toRpgDefinition, toRulesProfile } from "./campaign/campaignContentRowMappers.js";
import type {
  AddCampaignMembershipInput,
  ActorResource,
  AttachCampaignSessionInput,
  Character,
  CampaignAccess,
  CampaignDetail,
  CampaignMembership,
  CampaignMembershipRead,
  CampaignCharacterRead,
  CampaignRenameRequest,
  CampaignCharacterCreationOptionsResponse,
  CampaignSessionAttachment,
  CampaignTimeline,
  CommandEnvelope,
  ConsentEvent,
  CreateCharacterInput,
  CreateCampaignInput,
  DetachCampaignSessionInput,
  RenameCampaignInput,
  RulesProfile,
  RulesProfileIdentifier,
  Database,
  HarnessSettings,
  LoreEntry,
  NewLoreEntry,
  ProviderPricing,
  SceneState,
  Session,
  TokenUsage,
  UpdateHarnessInput,
  UsageSummary,
} from "../types.js";

/**
 * Optional dependencies and storage location for `createRepository`.
 *
 * The factory opens and owns a new SQLite connection for `dataDir`; it does
 * not accept a caller-owned connection. Omitted `clock`, `ids`, and `rng` use
 * the corresponding `systemRuntime` defaults. The returned repository must be
 * closed by its owner with `repository.close()` when it is no longer needed.
 */
export interface CreateRepositoryOptions extends Partial<RepositoryDependencies> {
  dataDir?: string;
}

function createCampaignActorOperations(
  db: DatabaseDriver.Database,
  progressionRepository: CharacterProgressionRepository,
) {
  const characterCreationOptionsRepository = createCampaignCharacterCreationOptionsRepository(db);
  const characterRosterRepository = createCampaignCharacterRosterOperations(db, projectLegacyPersonaDisplayName);
  const characterWorkspaceRepository = createCampaignCharacterWorkspaceRepository(db);
  const characterSheetSnapshotRepository = createCampaignCharacterSheetSnapshotRepository(
    db,
    progressionRepository,
    characterWorkspaceRepository,
  );
  return {
    getCampaignCharacterCreationOptions: (actor: string, campaignId: string) =>
      characterCreationOptionsRepository.getCampaignCharacterCreationOptions(actor, campaignId),
    getCampaignCharacterRoster: (actor: string, campaignId: string) =>
      characterRosterRepository.getCampaignCharacterRoster(actor, campaignId),
    getCampaignCharacterWorkspace: (actor: string, campaignId: string, campaignCharacterId: string) =>
      characterWorkspaceRepository.getCampaignCharacterWorkspace(actor, campaignId, campaignCharacterId),
    getCampaignCharacterSheetSnapshot: (actor: string, campaignId: string, campaignCharacterId: string) =>
      characterSheetSnapshotRepository.getCampaignCharacterSheetSnapshot(actor, campaignId, campaignCharacterId),
    ...createCampaignCharacterReadOperations(db),
  };
}

function runTransaction<T>(
  db: DatabaseDriver.Database,
  dependencies: RepositoryDependencies,
  callback: (repository: RepositoryUnitOfWork) => T,
): T {
  let active = true;
  const assertActive = () => {
    if (!active) throw new Error("transaction unit of work is no longer active");
  };
  const contentCatalogRepository = createContentCatalogRepository(db, dependencies.clock, () => {
    throw new Error("content catalog mutation cannot run inside a repository transaction");
  });
  const administrationRepository = createCampaignAdministrationRepository(db, dependencies, () => {
    throw new Error("campaign administration mutation cannot run inside a repository transaction");
  });
  const characterProgressionRepository = createCharacterProgressionRepository(db, dependencies, () => {
    throw new Error("character progression mutation cannot run inside a repository transaction");
  });
  const campaignActorRepository = createCampaignActorRepository(
    createCampaignActorOperations(db, characterProgressionRepository),
  );
  const campaignAccessRepository = createCampaignAccessRepository(db);
  const campaignEventReadRepository = createCampaignEventReadRepository(db);
  const campaignEventProjectionRepository = createCampaignEventProjectionRepo(campaignEventReadRepository);
  const campaignActorResourceRepository = createCampaignActorResourceRepository(db);
  const campaignMembershipReadRepository = createCampaignMembershipReadRepository(db);
  const campaignSessionAttachmentReadRepository = createCampaignSessionAttachmentReadRepository(db);
  const campaignRoomLinkingSnapshotRepository = createCampaignRoomLinkingSnapshotRepository(db);
  const campaignPlayReadRepository = createCampaignPlayReadRepository(db);
  const campaignAgentContextReadRepository = createCampaignAgentContextReadRepository(db);
  const campaignContentConfigurationReadRepository = createCampaignContentConfigurationReadRepository(db);
  const campaignDetailReadRepository = createCampaignDetailReadRepository({
    getCampaign: (actor, campaignId) => campaignAccessRepository.getCampaign(actor, campaignId),
    getCampaignContentConfiguration: (actor, campaignId) =>
      campaignContentConfigurationReadRepository.getCampaignContentConfiguration(actor, campaignId),
  });
  const campaignGlobalContentReadRepository = createCampaignGlobalContentReadRepository(db);
  const campaignContentSelectionReadRepository = createCampaignContentSelectionReadRepository(db, {
    rulesProfileProjection: RULES_PROFILE_PROJECTION,
    contentPackProjection: CONTENT_PACK_PROJECTION,
    toRulesProfile,
    toContentPack,
  });
  const campaignContentDefinitionReadRepository = createCampaignContentDefinitionReadRepository(db, {
    definitionProjection: DEFINITION_PROJECTION,
    definitionOrder: DEFINITION_ORDER,
    toRpgDefinition,
    verifyCatalogVisibilityProjection,
  });
  const companionRepository = createCompanionRepository(db, dependencies, (operation) => {
    assertActive();
    if (operation === "write") throw new Error("companion mutation cannot run inside a repository transaction");
  });
  const unitOfWork: RepositoryUnitOfWork = {
    getCompanionManagement: companionRepository.getCompanionManagement,
    getCompanionPublic: companionRepository.getCompanionPublic,
    getCampaignAdministration: (actorPrincipalId, campaignId) => {
      assertActive();
      return administrationRepository.getCampaignAdministration(actorPrincipalId, campaignId);
    },
    validateContentCatalog: (input) => {
      assertActive();
      return validateContentCatalog(input);
    },
    listContentCatalogPublications: (actorPrincipalId) => {
      assertActive();
      return contentCatalogRepository.listContentCatalogPublications(actorPrincipalId);
    },
    listContentCatalogPublicationPage: (actorPrincipalId, input) => {
      assertActive();
      return contentCatalogRepository.listContentCatalogPublicationPage(actorPrincipalId, input);
    },
    getContentCatalogForOwner: (actorPrincipalId, packId, packVersion) => {
      assertActive();
      return contentCatalogRepository.getContentCatalogForOwner(actorPrincipalId, packId, packVersion);
    },
    getCampaignContentCatalog: (actorPrincipalId, campaignId, packId, packVersion) => {
      assertActive();
      return contentCatalogRepository.getCampaignContentCatalog(actorPrincipalId, campaignId, packId, packVersion);
    },
    resolveCampaignCatalog: (actorPrincipalId, campaignId) => {
      assertActive();
      return contentCatalogRepository.resolveCampaignCatalog(actorPrincipalId, campaignId);
    },
    getCampaignCatalogReceipt: (actorPrincipalId, campaignId, commandId) => {
      assertActive();
      return contentCatalogRepository.getCampaignCatalogReceipt(actorPrincipalId, campaignId, commandId);
    },
    listCampaigns: (actorPrincipalId) => {
      assertActive();
      return campaignAccessRepository.listCampaigns(actorPrincipalId);
    },
    getCampaign: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignAccessRepository.getCampaign(actorPrincipalId, campaignId);
    },
    getCampaignDetail: (actorPrincipalId, campaignId) => {
      assertActive();
      // runTransaction owns the snapshot for all composed aggregate reads.
      return campaignDetailReadRepository.getCampaignDetail(actorPrincipalId, campaignId);
    },
    listCampaignTimelines: (actorPrincipalId, campaignId) => {
      assertActive();
      return listCampaignTimelinesReadSync(db, actorPrincipalId, campaignId);
    },
    getCampaignTimeline: (actorPrincipalId, campaignId, timelineId) => {
      assertActive();
      return getCampaignTimelineReadSync(db, actorPrincipalId, campaignId, timelineId);
    },
    listCampaignMemberships: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignMembershipReadRepository.listCampaignMemberships(actorPrincipalId, campaignId);
    },
    getCampaignMembership: (actorPrincipalId, campaignId, principalId) => {
      assertActive();
      return campaignMembershipReadRepository.getCampaignMembership(actorPrincipalId, campaignId, principalId);
    },
    listCampaignSessionAttachments: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignSessionAttachmentReadRepository.listCampaignSessionAttachments(actorPrincipalId, campaignId);
    },
    getCampaignSessionAttachment: (actorPrincipalId, campaignId, sessionId) => {
      assertActive();
      return campaignSessionAttachmentReadRepository.getCampaignSessionAttachment(
        actorPrincipalId,
        campaignId,
        sessionId,
      );
    },
    getCampaignPlayBootstrap: (actorPrincipalId, campaignId, sessionId) => {
      assertActive();
      return campaignPlayReadRepository.getCampaignPlayBootstrap(actorPrincipalId, campaignId, sessionId);
    },
    getCampaignAgentContextSnapshot: (actorPrincipalId, campaignId, sessionId, audience) => {
      assertActive();
      return campaignAgentContextReadRepository.getCampaignAgentContextSnapshot(
        actorPrincipalId,
        campaignId,
        sessionId,
        audience,
      );
    },
    getCampaignRoomLinkingSnapshot: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignRoomLinkingSnapshotRepository.getCampaignRoomLinkingSnapshot(actorPrincipalId, campaignId);
    },
    getCampaignContentConfiguration: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignContentConfigurationReadRepository.getCampaignContentConfiguration(actorPrincipalId, campaignId);
    },
    getCampaignCharacterCreationOptions: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignActorRepository.getCampaignCharacterCreationOptions(actorPrincipalId, campaignId);
    },
    getCampaignCharacterRoster: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignActorRepository.getCampaignCharacterRoster(actorPrincipalId, campaignId);
    },
    getCampaignCharacterWorkspace: (actorPrincipalId, campaignId, campaignCharacterId) => {
      assertActive();
      return campaignActorRepository.getCampaignCharacterWorkspace(actorPrincipalId, campaignId, campaignCharacterId);
    },
    getCampaignCharacterSheetSnapshot: (actorPrincipalId, campaignId, campaignCharacterId) => {
      assertActive();
      return campaignActorRepository.getCampaignCharacterSheetSnapshot(
        actorPrincipalId,
        campaignId,
        campaignCharacterId,
      );
    },
    listActorResources: (actorPrincipalId, campaignId, actorId) => {
      assertActive();
      return campaignActorResourceRepository.listActorResources(actorPrincipalId, campaignId, actorId);
    },
    getActorResource: (actorPrincipalId, campaignId, actorId, name) => {
      assertActive();
      return campaignActorResourceRepository.getActorResource(actorPrincipalId, campaignId, actorId, name);
    },
    listCampaignEvents: (actorPrincipalId, campaignId, timelineId) => {
      assertActive();
      return campaignEventReadRepository.listCampaignEvents(actorPrincipalId, campaignId, timelineId);
    },
    listPublicCampaignEvents: (actorPrincipalId, campaignId, timelineId, afterRevision, limit) => {
      assertActive();
      return campaignEventProjectionRepository.listPublicCampaignEvents(
        actorPrincipalId,
        campaignId,
        timelineId,
        afterRevision,
        limit,
      );
    },
    listRecentCampaignDiceEvents: (actorPrincipalId, campaignId, timelineId) => {
      assertActive();
      return campaignEventReadRepository.listRecentCampaignDiceEvents(actorPrincipalId, campaignId, timelineId);
    },
    getCommandReceipt: (actorPrincipalId, campaignId, commandId) => {
      assertActive();
      return campaignEventReadRepository.getCommandReceipt(actorPrincipalId, campaignId, commandId);
    },
    listCampaignCharacters: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignActorRepository.listCampaignCharacters(actorPrincipalId, campaignId);
    },
    getCampaignCharacter: (actorPrincipalId, campaignId, campaignCharacterId) => {
      assertActive();
      return campaignActorRepository.getCampaignCharacter(actorPrincipalId, campaignId, campaignCharacterId);
    },
    getCampaignCharacterByActorId: (actorPrincipalId, campaignId, actorId) => {
      assertActive();
      return campaignActorRepository.getCampaignCharacterByActorId(actorPrincipalId, campaignId, actorId);
    },
    listRulesProfiles: (actorPrincipalId) => {
      assertActive();
      return campaignGlobalContentReadRepository.listRulesProfiles(actorPrincipalId);
    },
    getRulesProfile: (actorPrincipalId, identifier) => {
      assertActive();
      return campaignGlobalContentReadRepository.getRulesProfile(actorPrincipalId, identifier);
    },
    listContentPacks: (actorPrincipalId) => {
      assertActive();
      return campaignGlobalContentReadRepository.listContentPacks(actorPrincipalId);
    },
    getContentPack: (actorPrincipalId, identifier) => {
      assertActive();
      return campaignGlobalContentReadRepository.getContentPack(actorPrincipalId, identifier);
    },
    listContentPackDefinitions: (actorPrincipalId, identifier) => {
      assertActive();
      return campaignGlobalContentReadRepository.listContentPackDefinitions(actorPrincipalId, identifier);
    },
    getContentPackDefinition: (actorPrincipalId, reference) => {
      assertActive();
      return campaignGlobalContentReadRepository.getContentPackDefinition(actorPrincipalId, reference);
    },
    getCampaignRulesProfile: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignContentSelectionReadRepository.getCampaignRulesProfile(actorPrincipalId, campaignId);
    },
    listCampaignContentPacks: (actorPrincipalId, campaignId) => {
      assertActive();
      return campaignContentSelectionReadRepository.listCampaignContentPacks(actorPrincipalId, campaignId);
    },
    listCampaignContentPackDefinitions: (actorPrincipalId, campaignId, identifier) => {
      assertActive();
      return campaignContentDefinitionReadRepository.listCampaignContentPackDefinitions(
        actorPrincipalId,
        campaignId,
        identifier,
      );
    },
    getCampaignContentPackDefinition: (actorPrincipalId, campaignId, reference) => {
      assertActive();
      return campaignContentDefinitionReadRepository.getCampaignContentPackDefinition(
        actorPrincipalId,
        campaignId,
        reference,
      );
    },
    getSession: (id) => {
      assertActive();
      return getSessionSync(db, id);
    },
    transitionSession: (id, state, reason) => {
      assertActive();
      return transitionSessionSync(db, dependencies.clock, id, state, reason);
    },
    addConsentEvent: (sessionId, scope, granted, note) => {
      assertActive();
      return addConsentEventSync(db, dependencies, sessionId, scope, granted, note);
    },
  };
  try {
    return db.transaction(() => {
      const result = callback(unitOfWork);
      if (
        result !== null &&
        (typeof result === "object" || typeof result === "function") &&
        typeof (result as { then?: unknown }).then === "function"
      ) {
        void Promise.resolve(result).catch(() => undefined);
        throw new TypeError("repository transaction callbacks must be synchronous");
      }
      return result;
    })();
  } finally {
    active = false;
  }
}

/**
 * Creates the composed campaign repository and its owned SQLite connection.
 *
 * `dataDir` defaults to `resolveDataDir()`, and omitted runtime dependencies
 * default to `systemRuntime`. Call `close()` exactly for the returned
 * repository's connection lifecycle; no caller-provided connection is shared
 * or closed by this factory.
 *
 * `transaction` callbacks must be synchronous. Their `RepositoryUnitOfWork`
 * is valid only while the callback is executing and must not be retained or
 * used after it returns. Do not close the repository from a unit-of-work
 * callback.
 */
function createRepositoryComposition<T>(
  options: CreateRepositoryOptions,
  createPrivateExtension?: (db: DatabaseDriver.Database, assertOpen: () => void) => T,
  openDatabase: (dir: string) => DatabaseDriver.Database = openRepositoryDatabase,
): { repository: Repository; privateExtension: T | undefined } {
  const dependencies: RepositoryDependencies = {
    clock: options.clock ?? systemRuntime.clock,
    ids: options.ids ?? systemRuntime.ids,
    rng: options.rng ?? systemRuntime.rng,
    contextInspectionProvenance: options.contextInspectionProvenance ?? "normal",
  };
  const resolvedDataDir = path.resolve(options.dataDir ?? resolveDataDir());
  const db = openDatabase(resolvedDataDir);
  const campaignCommandWriteOperations = createCampaignCommandWriteOperations(db, dependencies);
  const campaignEventReadRepository = createCampaignEventReadRepository(db);
  const campaignCommandRepository = createCampaignCommandRepository(
    {
      executeRollActorDice: (actor, input) => campaignCommandWriteOperations.executeRollActorDice(actor, input),
      executeRollActorDiceForVisibleCharacter: (actor, input, binding) =>
        campaignCommandWriteOperations.executeRollActorDiceForVisibleCharacter(actor, input, binding),
    },
    campaignEventReadRepository,
  );
  const campaignCharacterWriteRepository = createCampaignCharacterWriteRepository(db, dependencies);
  const diceRepository = createDiceRepository(db, dependencies, campaignCommandRepository);
  const campaignAccessRepository = createCampaignAccessRepository(db);
  const campaignMembershipReadRepository = createCampaignMembershipReadRepository(db);
  const campaignSessionAttachmentReadRepository = createCampaignSessionAttachmentReadRepository(db);
  const campaignRoomLinkingSnapshotRepository = createCampaignRoomLinkingSnapshotRepository(db);
  const campaignPlayReadRepository = createCampaignPlayReadRepository(db);
  const campaignAgentContextReadRepository = createCampaignAgentContextReadRepository(db);
  const campaignRoomSessionLifecycleRepository = createCampaignRoomSessionLifecycleRepository(db);
  const campaignContentConfigurationReadRepository = createCampaignContentConfigurationReadRepository(db);
  const campaignDetailReadRepository = createCampaignDetailReadRepository({
    getCampaign: (actor, campaignId) => campaignAccessRepository.getCampaign(actor, campaignId),
    getCampaignContentConfiguration: (actor, campaignId) =>
      campaignContentConfigurationReadRepository.getCampaignContentConfiguration(actor, campaignId),
  });
  const originalStarterSetupInspectionRepository = createOriginalStarterSetupInspectionRepository(db, {
    getCampaign: (actor, campaignId) => campaignAccessRepository.getCampaign(actor, campaignId),
    getCampaignDetail: (actor, campaignId) => campaignDetailReadRepository.getCampaignDetail(actor, campaignId),
    toRulesProfile,
    toContentPack,
    toRpgDefinition,
    sameMetadata,
  });
  const campaignContentWriteRepository = createCampaignContentWriteRepository(
    db,
    originalStarterSetupInspectionRepository,
  );
  const campaignGlobalContentReadRepository = createCampaignGlobalContentReadRepository(db);
  const campaignContentSelectionReadRepository = createCampaignContentSelectionReadRepository(db, {
    rulesProfileProjection: RULES_PROFILE_PROJECTION,
    contentPackProjection: CONTENT_PACK_PROJECTION,
    toRulesProfile,
    toContentPack,
  });
  const campaignContentDefinitionReadRepository = createCampaignContentDefinitionReadRepository(db, {
    definitionProjection: DEFINITION_PROJECTION,
    definitionOrder: DEFINITION_ORDER,
    toRpgDefinition,
    verifyCatalogVisibilityProjection,
  });
  const campaignCoreRepository = createCampaignCoreRepository(
    {
      createCampaign: (actor, input) => createCampaignCoreWriteSync(db, dependencies, actor, input),
      renameCampaign: (actor, campaignId, input) =>
        renameCampaignCoreWriteSync(db, dependencies.clock, actor, campaignId, input),
      renameCampaignIfUnchanged: (actor, campaignId, input) =>
        renameCampaignIfUnchangedCoreWriteSync(db, dependencies.clock, actor, campaignId, input),
      addCampaignMembership: (actor, campaignId, input) =>
        addCampaignMembershipCoreWriteSync(db, dependencies.clock, actor, campaignId, input),
      attachCampaignSession: (actor, input) => attachCampaignSessionCoreWriteSync(db, dependencies.clock, actor, input),
      detachCampaignSession: (actor, input) => detachCampaignSessionCoreWriteSync(db, actor, input),
      listCampaigns: (actor) => campaignAccessRepository.listCampaigns(actor),
      getCampaign: (actor, campaignId) => campaignAccessRepository.getCampaign(actor, campaignId),
      listCampaignTimelines: (actor, campaignId) => listCampaignTimelinesReadSync(db, actor, campaignId),
      getCampaignTimeline: (actor, campaignId, timelineId) =>
        getCampaignTimelineReadSync(db, actor, campaignId, timelineId),
      listCampaignMemberships: (actor, campaignId) =>
        campaignMembershipReadRepository.listCampaignMemberships(actor, campaignId),
      getCampaignMembership: (actor, campaignId, principalId) =>
        campaignMembershipReadRepository.getCampaignMembership(actor, campaignId, principalId),
      listCampaignSessionAttachments: (actor, campaignId) =>
        campaignSessionAttachmentReadRepository.listCampaignSessionAttachments(actor, campaignId),
      getCampaignSessionAttachment: (actor, campaignId, sessionId) =>
        campaignSessionAttachmentReadRepository.getCampaignSessionAttachment(actor, campaignId, sessionId),
      getCampaignRoomLinkingSnapshot: (actor, campaignId) =>
        campaignRoomLinkingSnapshotRepository.getCampaignRoomLinkingSnapshot(actor, campaignId),
      getCampaignRoomSessionLifecycle: (sessionId) =>
        campaignRoomSessionLifecycleRepository.getCampaignRoomSessionLifecycle(sessionId),
    },
    (campaignId, actor, type, payload, result, occurredAt) =>
      recordCompatibilityAdministrationAuditCoreWrite(db, campaignId, actor, type, payload, result, occurredAt),
  );
  const campaignLegacyCoreWriteRepository = createCampaignLegacyCoreWriteRepository(db, campaignCoreRepository);
  const campaignEventProjectionRepository = createCampaignEventProjectionRepo(campaignEventReadRepository);
  const campaignActorResourceRepository = createCampaignActorResourceRepository(db);
  let closed = false;
  let transactionDepth = 0;
  let atomicGenerationApplyDepth = 0;
  const assertOpen = () => {
    if (closed) throw new Error("repository is closed");
  };
  const rawAdministrationRepository = createCampaignAdministrationRepository(
    db,
    dependencies,
    () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("campaign administration mutation cannot run inside a repository transaction");
    },
    (sessionId) => {
      return campaignCoreRepository.getCampaignRoomSessionLifecycle(sessionId);
    },
  );
  const administrationRepository = new Proxy(rawAdministrationRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as CampaignAdministrationRepository;
  const rawContentCatalogRepository = createContentCatalogRepository(db, dependencies.clock, () => {
    assertOpen();
    if (transactionDepth > 0) throw new Error("content catalog mutation cannot run inside a repository transaction");
  });
  const contentCatalogRepository = new Proxy(rawContentCatalogRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as ContentCatalogRepository;
  const attunementRepository = createAttunementRepository(db, {
    clock: dependencies.clock,
    resolveMagicItem: (campaignId, definitionId) => {
      const catalog = contentCatalogRepository.resolveCampaignCatalog(LOCAL_OWNER_PRINCIPAL_ID, campaignId);
      if (!catalog) return null;
      for (const pack of catalog.contentPacks) {
        const projection = contentCatalogRepository.getCampaignContentCatalog(
          LOCAL_OWNER_PRINCIPAL_ID,
          campaignId,
          pack.packId,
          pack.packVersion,
        );
        if (!projection) continue;
        const definition = projection.definitions.find(
          (candidate) => candidate.reference.definitionId === definitionId,
        );
        if (definition === undefined || definition.reference.kind !== "item") continue;
        const magic = magicItemDefinitionFromCatalog(
          definition as unknown as Parameters<typeof magicItemDefinitionFromCatalog>[0],
        );
        if (magic !== null) return magic;
      }
      return null;
    },
  });
  const rawCharacterBuilderRepository = createCharacterBuilderRepository(db, dependencies, () => {
    assertOpen();
    if (transactionDepth > 0) throw new Error("character builder mutation cannot run inside a repository transaction");
  });
  const characterBuilderRepository = new Proxy(rawCharacterBuilderRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as CharacterBuilderRepository;
  const rawCharacterProgressionRepository = createCharacterProgressionRepository(db, dependencies, () => {
    assertOpen();
    if (transactionDepth > 0)
      throw new Error("character progression mutation cannot run inside a repository transaction");
  });
  const characterProgressionRepository = new Proxy(rawCharacterProgressionRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as CharacterProgressionRepository;
  const campaignActorRepository = createCampaignActorRepository(
    createCampaignActorOperations(db, characterProgressionRepository),
  );
  const m15Guard = () => {
    assertOpen();
    if (transactionDepth > 0) throw new Error("M1.5 mutation cannot run inside a repository transaction");
  };
  const rawActorResourceRepository = createActorResourceRepository(db, dependencies, m15Guard);
  const actorResourceRepository = new Proxy(rawActorResourceRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as ActorResourceRepository;
  const rawInventoryRepository = createInventoryRepository(db, dependencies, m15Guard);
  const inventoryRepository = new Proxy(rawInventoryRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as InventoryRepository;
  const rawEconomyRepository = createEconomyRepository(db, dependencies, m15Guard);
  const economyRepository = new Proxy(rawEconomyRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as EconomyRepository;
  const restRepository = createRestRepository(db, dependencies, m15Guard);
  const m16Guard = () => {
    assertOpen();
    if (transactionDepth > 0) throw new Error("M1.6 mutation cannot run inside a repository transaction");
  };
  const checkRepository = createCheckRepository(db, dependencies, m16Guard);
  const adventureCheckRepository = createAdventureCheckRepository(db, dependencies, m16Guard);
  const adventureInventoryRepository = createAdventureInventoryRepository(
    db,
    dependencies,
    inventoryRepository,
    rawActorResourceRepository,
    m15Guard,
  );
  const adventureCommerceRepository = createAdventureCommerceRepository(db, dependencies, economyRepository, m15Guard);
  const powerRepository = createPowerRepository(db, dependencies, m16Guard);
  const spellcastingRepository = createSpellcastingRepository(db, powerRepository);
  const effectRepository = createEffectRepository(db, dependencies, m16Guard);
  const actorGameplaySheetReadRepository = createActorGameplaySheetReadRepository(db, {
    campaignActors: campaignActorRepository,
    resources: actorResourceRepository,
    inventory: inventoryRepository,
    powers: powerRepository,
    effects: effectRepository,
  });
  const encounterRepository = createEncounterRepository(db, dependencies, () => {
    assertOpen();
    if (transactionDepth > 0 && atomicGenerationApplyDepth === 0)
      throw new Error("M1.7 mutation cannot run inside a repository transaction");
  });
  const tacticalMapRepository = createTacticalMapRepository(db, dependencies, () => {
    assertOpen();
    if (transactionDepth > 0) throw new Error("tactical map operation cannot run inside a repository transaction");
  });
  const adventurePowerRestRepository = createAdventurePowerRestRepository(
    db,
    dependencies,
    powerRepository,
    restRepository,
    encounterRepository,
    () => assertOpen(),
  );
  const worldDependencies = {
    ...dependencies,
    // Resolved when a ruling travels, long after the freeform repository below exists.
    travelToNewPlace: (
      principalId: string,
      input: {
        campaignId: string;
        sessionId: string;
        actorId: string;
        partyActorIds: string[];
        destination: string;
        near: boolean;
      },
    ) => {
      const made = freeformTravelRepository.materializeFreeformTravel(
        principalId,
        input.campaignId,
        input.sessionId,
        input.actorId,
        `go to ${input.destination}`,
        { partyActorIds: input.partyActorIds, near: input.near },
      );
      return made.status === "materialized" ? { name: made.candidate.name } : null;
    },
    introducePlace: (
      principalId: string,
      { campaignId, sessionId, actorId, ...place }: SceneOf & { name: string; about: string; near: boolean },
    ) => freeformTravelRepository.introduceFreeformPlace(principalId, campaignId, sessionId, actorId, place),
    introduceNpc: (
      principalId: string,
      { campaignId, sessionId, actorId, ...named }: SceneOf & { name: string; about: string },
    ) => {
      const made = freeformNpcRepository.materializeFreeformNpc(principalId, campaignId, sessionId, actorId, "", {
        named,
      });
      return made.status === "materialized" ? { npcId: made.npcId, name: made.candidate.name } : null;
    },
  };
  const worldRepository = createWorldRepository(db, worldDependencies, () => {
    assertOpen();
    if (transactionDepth > 0) throw new Error("world operation cannot run inside a repository transaction");
  });
  const rawQuestRepository = createQuestRepository(
    db,
    LOCAL_OWNER_PRINCIPAL_ID,
    () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("M2.10 quest operation cannot run inside a repository transaction");
    },
    dependencies,
    rawCharacterProgressionRepository,
  );
  const questRepository = new Proxy(rawQuestRepository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertOpen();
        return value(...args);
      };
    },
  }) as QuestRepository;
  const adventureQuestProgressionRepository = createAdventureQuestProgressionRepository(
    db,
    dependencies,
    questRepository,
    characterProgressionRepository,
    () => assertOpen(),
  );
  const storyRepository = createStoryRepository(db, {
    ...dependencies,
    guard: () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("M2.10 story operation cannot run inside a repository transaction");
    },
  });
  const companionRepository = createCompanionRepository(db, dependencies, (operation) => {
    assertOpen();
    if (operation === "write" && transactionDepth > 0) {
      throw new Error("companion mutation cannot run inside a repository transaction");
    }
  });
  const adventureTurnRepository = createAdventureTurnRepository(
    db,
    { ...dependencies, getActorGameplaySheet: actorGameplaySheetReadRepository.getActorGameplaySheet },
    () => {
      assertOpen();
      if (transactionDepth > 0 && atomicGenerationApplyDepth === 0)
        throw new Error("M1.10 operation cannot run inside a repository transaction");
    },
    {
      executeSetActorAttribute: (principal, input) =>
        campaignCommandWriteOperations.executeSetActorAttribute(principal, input),
      executeRollActorDice: (principal, input) => diceRepository.executeRollActorDice(principal, input),
      resolveCombatAction: (principal, encounterId, input) =>
        encounterRepository.resolveCombatAction(principal, encounterId, input),
      executeInventoryAction: (principal, turnId, proposalId) =>
        adventureInventoryRepository.executeAdventureInventoryProposal(principal, turnId, proposalId),
      executeCommerceAction: (principal, turnId, proposalId) =>
        adventureCommerceRepository.executeAdventureCommerceProposal(principal, turnId, proposalId),
      executePowerRestAction: (principal, turnId, proposalId) =>
        adventurePowerRestRepository.executeAdventurePowerRestProposal(principal, turnId, proposalId),
      executeQuestProgressionAction: (principal, turnId, proposalId) =>
        adventureQuestProgressionRepository.executeAdventureQuestProgressionProposal(principal, turnId, proposalId),
    },
  );
  const exactCandidateRepository = createExactCandidateRepository(db, dependencies, () => {
    assertOpen();
    if (transactionDepth > 0) throw new Error("exact candidate operation cannot run inside a repository transaction");
  });
  const exactCandidateProviderBridge = createExactCandidateProviderBridgeRepository(
    db,
    dependencies,
    () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("exact candidate provider bridge cannot run inside a repository transaction");
    },
    exactCandidateRepository,
  );
  const campaignGenerationRepository = createCampaignGenerationRepository(
    db,
    dependencies,
    adventureTurnRepository,
    () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("campaign generation operation cannot run inside a repository transaction");
    },
  );
  const freeformTravelRepository = createFreeformTravelRepository(
    db,
    dependencies,
    {
      getDraftByIdempotencyKey: (principalId, campaignId, idempotencyKey) =>
        adventureTurnRepository.getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey),
      createDraft: (principalId, input) => adventureTurnRepository.createGenerationDraft(principalId, input),
      getContentRevision: (principalId, campaignId) =>
        campaignGenerationRepository.getCampaignGenerationContext(principalId, campaignId, [])?.revision ?? null,
      recordCandidate: (draftId, content) =>
        campaignGenerationRepository.recordCampaignGenerationCandidate(draftId, content, []),
      applyDraft: (principalId, input) =>
        campaignGenerationRepository.applyCampaignContentGenerationDraftAtomically(principalId, input),
      travelActor: (principalId, actorId, input) => worldRepository.travelActor(principalId, actorId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("freeform travel operation cannot run inside a repository transaction");
    },
  );
  const freeformNpcRepository = createFreeformNpcRepository(
    db,
    dependencies,
    {
      getDraftByIdempotencyKey: (principalId, campaignId, idempotencyKey) =>
        adventureTurnRepository.getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey),
      createDraft: (principalId, input) => adventureTurnRepository.createGenerationDraft(principalId, input),
      getContentRevision: (principalId, campaignId) =>
        campaignGenerationRepository.getCampaignGenerationContext(principalId, campaignId, [])?.revision ?? null,
      recordCandidate: (draftId, content) =>
        campaignGenerationRepository.recordCampaignGenerationCandidate(draftId, content, []),
      applyDraft: (principalId, input) =>
        campaignGenerationRepository.applyCampaignContentGenerationDraftAtomically(principalId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("freeform npc operation cannot run inside a repository transaction");
    },
  );
  const freeformLoreRepository = createFreeformLoreRepository(
    db,
    dependencies,
    {
      getDraftByIdempotencyKey: (principalId, campaignId, idempotencyKey) =>
        adventureTurnRepository.getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey),
      createDraft: (principalId, input) => adventureTurnRepository.createGenerationDraft(principalId, input),
      getContentRevision: (principalId, campaignId) =>
        campaignGenerationRepository.getCampaignGenerationContext(principalId, campaignId, [])?.revision ?? null,
      recordCandidate: (draftId, content) =>
        campaignGenerationRepository.recordCampaignGenerationCandidate(draftId, content, []),
      applyDraft: (principalId, input) =>
        campaignGenerationRepository.applyCampaignContentGenerationDraftAtomically(principalId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("freeform lore operation cannot run inside a repository transaction");
    },
  );
  const freeformQuestRepository = createFreeformQuestRepository(
    db,
    dependencies,
    {
      getDraftByIdempotencyKey: (principalId, campaignId, idempotencyKey) =>
        adventureTurnRepository.getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey),
      createDraft: (principalId, input) => adventureTurnRepository.createGenerationDraft(principalId, input),
      getContentRevision: (principalId, campaignId) =>
        campaignGenerationRepository.getCampaignGenerationContext(principalId, campaignId, [])?.revision ?? null,
      recordCandidate: (draftId, content) =>
        campaignGenerationRepository.recordCampaignGenerationCandidate(draftId, content, []),
      applyDraft: (principalId, input) =>
        campaignGenerationRepository.applyCampaignContentGenerationDraftAtomically(principalId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("freeform quest operation cannot run inside a repository transaction");
    },
  );
  const freeformRumorRepository = createFreeformRumorRepository(
    db,
    dependencies,
    {
      getDraftByIdempotencyKey: (principalId, campaignId, idempotencyKey) =>
        adventureTurnRepository.getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey),
      createDraft: (principalId, input) => adventureTurnRepository.createGenerationDraft(principalId, input),
      getContentRevision: (principalId, campaignId) =>
        campaignGenerationRepository.getCampaignGenerationContext(principalId, campaignId, [])?.revision ?? null,
      recordCandidate: (draftId, content) =>
        campaignGenerationRepository.recordCampaignGenerationCandidate(draftId, content, []),
      applyDraft: (principalId, input) =>
        campaignGenerationRepository.applyCampaignContentGenerationDraftAtomically(principalId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("freeform rumor operation cannot run inside a repository transaction");
    },
  );
  const freeformShopRepository = createFreeformShopRepository(
    db,
    dependencies,
    {
      getDraftByIdempotencyKey: (principalId, campaignId, idempotencyKey) =>
        adventureTurnRepository.getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey),
      createDraft: (principalId, input) => adventureTurnRepository.createGenerationDraft(principalId, input),
      getContentRevision: (principalId, campaignId) =>
        campaignGenerationRepository.getCampaignGenerationContext(principalId, campaignId, [])?.revision ?? null,
      recordCandidate: (draftId, content) =>
        campaignGenerationRepository.recordCampaignGenerationCandidate(draftId, content, []),
      applyDraft: (principalId, input) =>
        campaignGenerationRepository.applyCampaignContentGenerationDraftAtomically(principalId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("freeform shop operation cannot run inside a repository transaction");
    },
  );
  const freeformEncounterRepository = createFreeformEncounterRepository(
    db,
    dependencies,
    {
      createEncounter: (principalId, campaignId, input) =>
        encounterRepository.createEncounter(principalId, campaignId, input),
      startEncounter: (principalId, encounterId, input) =>
        encounterRepository.startEncounter(principalId, encounterId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("freeform encounter operation cannot run inside a repository transaction");
    },
  );
  const freeformFactionRepository = createFreeformFactionRepository(
    db,
    dependencies,
    {
      getDraftByIdempotencyKey: (principalId, campaignId, idempotencyKey) =>
        adventureTurnRepository.getGenerationDraftByIdempotencyKey(principalId, campaignId, idempotencyKey),
      createDraft: (principalId, input) => adventureTurnRepository.createGenerationDraft(principalId, input),
      getContentRevision: (principalId, campaignId) =>
        campaignGenerationRepository.getCampaignGenerationContext(principalId, campaignId, [])?.revision ?? null,
      recordCandidate: (draftId, content) =>
        campaignGenerationRepository.recordCampaignGenerationCandidate(draftId, content, []),
      applyDraft: (principalId, input) =>
        campaignGenerationRepository.applyCampaignContentGenerationDraftAtomically(principalId, input),
    },
    () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("freeform faction operation cannot run inside a repository transaction");
    },
  );
  const campaignAdministrationIntegrationRepository = createCampaignAdministrationIntegrationRepository(
    db,
    dependencies,
    () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("campaign administration integration cannot run inside a repository transaction");
    },
  );
  const activationReadinessInspector = createCampaignRoomActivationReadinessInspector(db, (principalId, campaignId) =>
    contentCatalogRepository.resolveCampaignCatalog(principalId, campaignId),
  );
  const campaignDmReadinessRepository = createCampaignDmReadinessRepository(db, activationReadinessInspector, () =>
    assertOpen(),
  );
  const campaignContextInspectionRepository = createCampaignContextInspectionReadRepository(db);
  const recallRepository = createCampaignRecallReadRepository(db, {
    getCampaignAgentContextSnapshot: (...args) =>
      campaignAgentContextReadRepository.getCampaignAgentContextSnapshot(...args),
    getAdventureCheckPublicReceipt: (...args) => adventureCheckRepository.getAdventureCheckPublicReceipt(...args),
    getAdventureReceipt: (principal, turn, command, kind) =>
      kind === "inventory-receipt"
        ? adventureInventoryRepository.getAdventureInventoryNarrationReceipt(principal, turn, command)
        : kind === "commerce-receipt"
          ? adventureCommerceRepository.getAdventureCommerceNarrationReceipt(principal, turn, command)
          : kind === "travel-receipt"
            ? (exactCandidateProviderBridge.getExactCandidateTravelNarrationReceipt(principal, turn, command) ??
              ((journey) =>
                journey
                  ? {
                      kind: "journey",
                      destination: journey.destination,
                      currentLocation: journey.currentLocation,
                      status: journey.status,
                      interruption: journey.interruption ? journey.interruption.event.summary : null,
                      legs: journey.path.length,
                      elapsedMinutes: journey.elapsedMinutes,
                    }
                  : null)(worldRepository.getActorJourneyNarrationReceipt(principal, turn, command)))
            : kind === "quest-receipt"
              ? questRepository.getAdventureQuestNarrationReceipt(principal, turn, command)
              : kind === "combat-receipt"
                ? (adventureTurnRepository.getAgentCombatReceipt(
                    principal,
                    adventureTurnRepository.getAdventureTurn(principal, turn)!.campaignId,
                    command,
                  )?.resolution ?? null)
                : (adventureQuestProgressionRepository.getAdventureQuestProgressionNarrationReceipt(
                    principal,
                    turn,
                    command,
                  ) ?? adventurePowerRestRepository.getAdventurePowerRestNarrationReceipt(principal, turn, command)),
    getAttemptPublicReceipt: (principal, campaign, command) =>
      worldRepository.getAttemptPublicReceipt(principal, campaign, command),
    getMechanicReceipt: (principal, campaign, command) => {
      const receipt = campaignEventReadRepository.getCommandReceipt(principal, campaign, command);
      return receipt ? receipt.events.map((event) => ({ type: event.type, data: event.data })) : null;
    },
  });
  const agentObservationRepository = createAgentObservationRepository(db, dependencies);
  const agentObservationReadRepository = createAgentObservationReadRepository(db);
  const repository: Repository = {
    ...agentObservationRepository,
    ...agentObservationReadRepository,
    ...recallRepository,
    ...campaignDmReadinessRepository,
    ...campaignContextInspectionRepository,
    ...createCampaignDmRepository(
      db,
      dependencies,
      {
        ...encounterRepository,
        ...storyRepository,
        ...campaignGenerationRepository,
        ...adventureTurnRepository,
        ...adventureCheckRepository,
        ...campaignAdministrationIntegrationRepository,
        ...freeformTravelRepository,
        ...freeformNpcRepository,
        ...freeformLoreRepository,
        ...freeformShopRepository,
        ...freeformEncounterRepository,
        ...freeformQuestRepository,
        ...freeformRumorRepository,
        ...freeformFactionRepository,
        ...recallRepository,
        getCampaignAgentContextSnapshot: (principal, campaign, session, audience) =>
          createCampaignAgentContextReadRepository(db).getCampaignAgentContextSnapshot(
            principal,
            campaign,
            session,
            audience,
          ),
      },
      () => assertOpen(),
    ),
    ...createCampaignStartingLocationRepository(db, dependencies, () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("starting-location operation cannot run inside a repository transaction");
    }),
    ...createCampaignStartupRepository(db, dependencies, () => assertOpen()),
    ...createCampaignRoomActivationRepository(
      db,
      dependencies,
      () => {
        assertOpen();
        if (transactionDepth > 0) throw new Error("room activation cannot run inside a repository transaction");
      },
      (principalId, campaignId) => contentCatalogRepository.resolveCampaignCatalog(principalId, campaignId),
    ),
    ...createCampaignRoomParticipantRepository(db, dependencies, () => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("room participant operation cannot run inside a repository transaction");
    }),
    ...administrationRepository,
    ...contentCatalogRepository,
    ...characterBuilderRepository,
    ...characterProgressionRepository,
    ...actorResourceRepository,
    ...inventoryRepository,
    ...economyRepository,
    ...restRepository,
    ...attunementRepository,
    ...checkRepository,
    ...adventureCheckRepository,
    ...adventureInventoryRepository,
    ...adventureCommerceRepository,
    ...adventurePowerRestRepository,
    ...adventureQuestProgressionRepository,
    ...powerRepository,
    ...spellcastingRepository,
    ...effectRepository,
    ...actorGameplaySheetReadRepository,
    ...encounterRepository,
    ...tacticalMapRepository,
    ...worldRepository,
    ...companionRepository,
    ...questRepository,
    ...storyRepository,
    ...adventureTurnRepository,
    ...exactCandidateRepository,
    ...exactCandidateProviderBridge,
    ...campaignGenerationRepository,
    ...freeformTravelRepository,
    ...freeformNpcRepository,
    ...freeformLoreRepository,
    ...freeformShopRepository,
    ...freeformEncounterRepository,
    ...freeformQuestRepository,
    ...freeformRumorRepository,
    ...freeformFactionRepository,
    ...campaignAdministrationIntegrationRepository,
    applyEncounterGenerationDraftAtomically: (principalId: string, input: DraftMutationInput) => {
      assertOpen();
      const key = (scope: string) =>
        `${scope}:${createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 48)}`;
      transactionDepth += 1;
      atomicGenerationApplyDepth += 1;
      try {
        return db
          .transaction(() => {
            const before = adventureTurnRepository.getGenerationDraft(principalId, input.draftId);
            if (!before || !("stagedContent" in before)) throw new Error("generation draft is unavailable");
            if (before.state === "applied") {
              const appliedCommand = db
                .prepare(
                  `SELECT idempotency_key FROM adventure_coordination_commands_v36
              WHERE aggregate_kind='draft' AND campaign_id=? AND aggregate_id=? AND mutation_type='draft-apply'`,
                )
                .get(before.campaignId, before.draftId) as { idempotency_key: string } | undefined;
              if (appliedCommand?.idempotency_key !== key("encounter-apply"))
                throw new AdventureTurnConflictError("idempotency key was reused");
              const encounterId = resourceIdSchema.safeParse(
                (before.applyReceipt?.result as { encounterId?: unknown } | undefined)?.encounterId,
              );
              if (!encounterId.success) throw new Error("applied encounter draft has no encounter receipt");
              return { draft: before, encounterId: encounterId.data };
            }
            const staged = stagedEncounterGenerationSchema.parse(before.stagedContent);
            const reviewed = adventureTurnRepository.reviewGenerationDraft(principalId, {
              draftId: before.draftId,
              decision: "approved",
              expectedDraftRevision: input.expectedDraftRevision,
              expectedCampaignRevision: before.campaignRevision,
              idempotencyKey: key("encounter-review"),
            });
            const encounter = encounterRepository.createEncounter(principalId, before.campaignId, {
              sessionId: staged.sessionId,
              name: staged.encounter.name,
              combatants: [
                ...staged.partyActorIds.map((actorId) => ({
                  kind: "actor" as const,
                  actorId,
                  team: "allies" as const,
                })),
                ...staged.encounter.combatants,
              ],
              idempotencyKey: key("encounter-create"),
            });
            const draft = adventureTurnRepository.applyGenerationDraft(principalId, {
              draftId: before.draftId,
              expectedDraftRevision: reviewed.revision,
              expectedCampaignRevision: reviewed.campaignRevision,
              idempotencyKey: key("encounter-apply"),
              result: { scope: "encounter", encounterId: encounter.encounter.encounterId },
            });
            return { draft, encounterId: encounter.encounter.encounterId };
          })
          .immediate();
      } finally {
        atomicGenerationApplyDepth -= 1;
        transactionDepth -= 1;
      }
    },
    // Deliberately small, closed command service: generated prose can create only
    // reviewed public world records and conservative, catalog-free NPC baselines.
    installMechanicsStarterCatalog: (actorPrincipalId) =>
      contentCatalogRepository.publishContentCatalog(actorPrincipalId, MECHANICS_STARTER_CATALOG),
    configureMechanicsStarterCatalog: (actorPrincipalId, campaignId, input) => {
      const result = contentCatalogRepository.configureCampaignCatalog(actorPrincipalId, campaignId, {
        rulesProfileId: MECHANICS_STARTER_RULES_PROFILE_ID,
        contentPacks: [
          {
            packId: MECHANICS_STARTER_CATALOG.manifest.packId,
            packVersion: MECHANICS_STARTER_CATALOG.manifest.packVersion,
          },
        ],
        expectedRevision: input.expectedRevision,
        idempotencyKey: input.idempotencyKey,
      });
      contentCatalogRepository.pinCampaignExecutableDefinitions(actorPrincipalId, campaignId);
      return result;
    },
    installSrdStarterCatalog: (actorPrincipalId) =>
      contentCatalogRepository.publishContentCatalog(actorPrincipalId, SRD_5_1_STARTER_CATALOG),
    configureSrdStarterCatalog: (actorPrincipalId, campaignId, input) => {
      const result = contentCatalogRepository.configureCampaignCatalog(actorPrincipalId, campaignId, {
        rulesProfileId: SRD_5_1_STARTER_RULES_PROFILE_ID,
        contentPacks: [
          {
            packId: SRD_5_1_STARTER_CATALOG.manifest.packId,
            packVersion: SRD_5_1_STARTER_CATALOG.manifest.packVersion,
          },
        ],
        expectedRevision: input.expectedRevision,
        idempotencyKey: input.idempotencyKey,
      });
      contentCatalogRepository.pinCampaignExecutableDefinitions(actorPrincipalId, campaignId);
      return result;
    },
    inspectOriginalStarterSetup: (actorPrincipalId, campaignId) => {
      assertOpen();
      // One SQLite read transaction owns authority, campaign and content state.
      return db.transaction(() =>
        originalStarterSetupInspectionRepository.inspectOriginalStarterSetup(actorPrincipalId, campaignId),
      )();
    },
    installOriginalStarterContent: (actorPrincipalId, campaignId) => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("original starter installation cannot run inside a repository transaction");
      return campaignContentWriteRepository.installOriginalStarterContent(
        actorPrincipalId,
        campaignId,
        installContentPackInputSchema.parse(ORIGINAL_STARTER_MANIFEST),
      );
    },
    configureOriginalStarterContent: (actorPrincipalId, campaignId) => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("original starter configuration cannot run inside a repository transaction");
      return campaignContentWriteRepository.configureOriginalStarterContent(actorPrincipalId, campaignId, {
        rulesProfileId: ORIGINAL_STARTER_RULES_PROFILE_ID,
        contentPacks: [{ packId: ORIGINAL_STARTER_PACK_ID, packVersion: ORIGINAL_STARTER_PACK_VERSION }],
      });
    },
    listCampaigns: (actorPrincipalId) => {
      assertOpen();
      return campaignCoreRepository.listCampaigns(actorPrincipalId);
    },
    getCampaign: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignCoreRepository.getCampaign(actorPrincipalId, campaignId);
    },
    getCampaignDetail: (actorPrincipalId, campaignId) => {
      assertOpen();
      // Both authorization and content graph reconstruction must observe the
      // same SQLite snapshot; do not split this aggregate across requests.
      return db.transaction(() => campaignDetailReadRepository.getCampaignDetail(actorPrincipalId, campaignId))();
    },
    listCampaignTimelines: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignCoreRepository.listCampaignTimelines(actorPrincipalId, campaignId);
    },
    getCampaignTimeline: (actorPrincipalId, campaignId, timelineId) => {
      assertOpen();
      return campaignCoreRepository.getCampaignTimeline(actorPrincipalId, campaignId, timelineId);
    },
    listCampaignMemberships: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignCoreRepository.listCampaignMemberships(actorPrincipalId, campaignId);
    },
    getCampaignMembership: (actorPrincipalId, campaignId, principalId) => {
      assertOpen();
      return campaignCoreRepository.getCampaignMembership(actorPrincipalId, campaignId, principalId);
    },
    listCampaignSessionAttachments: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignCoreRepository.listCampaignSessionAttachments(actorPrincipalId, campaignId);
    },
    getCampaignSessionAttachment: (actorPrincipalId, campaignId, sessionId) => {
      assertOpen();
      return campaignCoreRepository.getCampaignSessionAttachment(actorPrincipalId, campaignId, sessionId);
    },
    getCampaignPlayBootstrap: (actorPrincipalId, campaignId, sessionId) => {
      assertOpen();
      return campaignPlayReadRepository.getCampaignPlayBootstrap(actorPrincipalId, campaignId, sessionId);
    },
    getCampaignAgentContextSnapshot: (actorPrincipalId, campaignId, sessionId, audience) => {
      assertOpen();
      // All authorization, target-control, and bounded projection reads share
      // one deferred SQLite snapshot rather than racing across domain reads.
      return db
        .transaction(() =>
          campaignAgentContextReadRepository.getCampaignAgentContextSnapshot(
            actorPrincipalId,
            campaignId,
            sessionId,
            audience,
          ),
        )
        .deferred();
    },
    getCampaignRoomLinkingSnapshot: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignCoreRepository.getCampaignRoomLinkingSnapshot(actorPrincipalId, campaignId);
    },
    getCampaignContentConfiguration: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignContentConfigurationReadRepository.getCampaignContentConfiguration(actorPrincipalId, campaignId);
    },
    getCampaignCharacterCreationOptions: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignActorRepository.getCampaignCharacterCreationOptions(actorPrincipalId, campaignId);
    },
    getCampaignCharacterRoster: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignActorRepository.getCampaignCharacterRoster(actorPrincipalId, campaignId);
    },
    getCampaignCharacterWorkspace: (actorPrincipalId, campaignId, campaignCharacterId) => {
      assertOpen();
      return campaignActorRepository.getCampaignCharacterWorkspace(actorPrincipalId, campaignId, campaignCharacterId);
    },
    getCampaignCharacterSheetSnapshot: (actorPrincipalId, campaignId, campaignCharacterId) => {
      assertOpen();
      // Both reads must see the same authority, ancestry, and progression state.
      return db.transaction(() =>
        campaignActorRepository.getCampaignCharacterSheetSnapshot(actorPrincipalId, campaignId, campaignCharacterId),
      )();
    },
    listActorResources: (actorPrincipalId, campaignId, actorId) => {
      assertOpen();
      return campaignActorResourceRepository.listActorResources(actorPrincipalId, campaignId, actorId);
    },
    getActorResource: (actorPrincipalId, campaignId, actorId, name) => {
      assertOpen();
      return campaignActorResourceRepository.getActorResource(actorPrincipalId, campaignId, actorId, name);
    },
    listCampaignEvents: (actorPrincipalId, campaignId, timelineId) => {
      assertOpen();
      return campaignEventReadRepository.listCampaignEvents(actorPrincipalId, campaignId, timelineId);
    },
    listPublicCampaignEvents: (actorPrincipalId, campaignId, timelineId, afterRevision, limit) => {
      assertOpen();
      return campaignEventProjectionRepository.listPublicCampaignEvents(
        actorPrincipalId,
        campaignId,
        timelineId,
        afterRevision,
        limit,
      );
    },
    listRecentCampaignDiceEvents: (actorPrincipalId, campaignId, timelineId) => {
      assertOpen();
      return diceRepository.listRecentCampaignDiceEvents(actorPrincipalId, campaignId, timelineId);
    },
    getCommandReceipt: (actorPrincipalId, campaignId, commandId) => {
      assertOpen();
      return diceRepository.getCommandReceipt(actorPrincipalId, campaignId, commandId);
    },
    listCampaignCharacters: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignActorRepository.listCampaignCharacters(actorPrincipalId, campaignId);
    },
    getCampaignCharacter: (actorPrincipalId, campaignId, campaignCharacterId) => {
      assertOpen();
      return campaignActorRepository.getCampaignCharacter(actorPrincipalId, campaignId, campaignCharacterId);
    },
    getCampaignCharacterByActorId: (actorPrincipalId, campaignId, actorId) => {
      assertOpen();
      return campaignActorRepository.getCampaignCharacterByActorId(actorPrincipalId, campaignId, actorId);
    },
    listRulesProfiles: (actorPrincipalId) => {
      assertOpen();
      return campaignGlobalContentReadRepository.listRulesProfiles(actorPrincipalId);
    },
    getRulesProfile: (actorPrincipalId, identifier) => {
      assertOpen();
      return campaignGlobalContentReadRepository.getRulesProfile(actorPrincipalId, identifier);
    },
    listContentPacks: (actorPrincipalId) => {
      assertOpen();
      return campaignGlobalContentReadRepository.listContentPacks(actorPrincipalId);
    },
    getContentPack: (actorPrincipalId, identifier) => {
      assertOpen();
      return campaignGlobalContentReadRepository.getContentPack(actorPrincipalId, identifier);
    },
    listContentPackDefinitions: (actorPrincipalId, identifier) => {
      assertOpen();
      return campaignGlobalContentReadRepository.listContentPackDefinitions(actorPrincipalId, identifier);
    },
    getContentPackDefinition: (actorPrincipalId, reference) => {
      assertOpen();
      return campaignGlobalContentReadRepository.getContentPackDefinition(actorPrincipalId, reference);
    },
    getCampaignRulesProfile: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignContentSelectionReadRepository.getCampaignRulesProfile(actorPrincipalId, campaignId);
    },
    listCampaignContentPacks: (actorPrincipalId, campaignId) => {
      assertOpen();
      return campaignContentSelectionReadRepository.listCampaignContentPacks(actorPrincipalId, campaignId);
    },
    listCampaignContentPackDefinitions: (actorPrincipalId, campaignId, identifier) => {
      assertOpen();
      return campaignContentDefinitionReadRepository.listCampaignContentPackDefinitions(
        actorPrincipalId,
        campaignId,
        identifier,
      );
    },
    getCampaignContentPackDefinition: (actorPrincipalId, campaignId, reference) => {
      assertOpen();
      return campaignContentDefinitionReadRepository.getCampaignContentPackDefinition(
        actorPrincipalId,
        campaignId,
        reference,
      );
    },
    addCampaignMembership: (actorPrincipalId, campaignId, input) => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("campaign membership addition cannot run inside a repository transaction");
      return campaignLegacyCoreWriteRepository.addCampaignMembership(actorPrincipalId, campaignId, input);
    },
    createCampaign: (actorPrincipalId, input) => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("campaign creation cannot run inside a repository transaction");
      return campaignLegacyCoreWriteRepository.createCampaign(actorPrincipalId, input);
    },
    renameCampaign: (actorPrincipalId, campaignId, input) => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("campaign rename cannot run inside a repository transaction");
      return campaignLegacyCoreWriteRepository.renameCampaign(actorPrincipalId, campaignId, input);
    },
    renameCampaignIfUnchanged: (actorPrincipalId, campaignId, input) => {
      assertOpen();
      if (transactionDepth > 0) {
        throw new Error("stale-safe campaign rename cannot run inside a repository transaction");
      }
      return campaignLegacyCoreWriteRepository.renameCampaignIfUnchanged(actorPrincipalId, campaignId, input);
    },
    attachCampaignSession: (actorPrincipalId, input) => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("campaign session attachment cannot run inside a repository transaction");
      return campaignLegacyCoreWriteRepository.attachCampaignSession(actorPrincipalId, input);
    },
    detachCampaignSession: (actorPrincipalId, input) => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("campaign session detachment cannot run inside a repository transaction");
      return campaignLegacyCoreWriteRepository.detachCampaignSession(actorPrincipalId, input);
    },
    installContentPack: (actorPrincipalId, input) => {
      assertOpen();
      if (transactionDepth > 0) throw new Error("content pack installation cannot run inside a repository transaction");
      return campaignContentWriteRepository.installContentPack(actorPrincipalId, input);
    },
    configureCampaignContent: (actorPrincipalId, campaignId, input) => {
      assertOpen();
      if (transactionDepth > 0) {
        throw new Error("campaign content configuration cannot run inside a repository transaction");
      }
      return campaignContentWriteRepository.configureCampaignContent(actorPrincipalId, campaignId, input);
    },
    createCampaignCharacter: (actorPrincipalId, input) => {
      assertOpen();
      if (transactionDepth > 0)
        throw new Error("campaign character creation cannot run inside a repository transaction");
      // Preserve the generic repository's established public return shape.
      return campaignCharacterWriteRepository.createCampaignCharacter(actorPrincipalId, input);
    },
    createOriginalStarterCampaignCharacter: (actorPrincipalId, input) => {
      assertOpen();
      if (transactionDepth > 0) {
        throw new Error("original starter campaign character creation cannot run inside a repository transaction");
      }
      return campaignCharacterWriteRepository.createOriginalStarterCampaignCharacter(actorPrincipalId, input);
    },
    recordAgentObservation: (principalId, input) => {
      assertOpen();
      const authorize = () => {
        const membership = db
          .prepare(
            `SELECT 1 FROM campaign_memberships
          WHERE campaign_id=? AND principal_id=? AND role IN ('owner','gm')`,
          )
          .get(input.campaignId, principalId);
        if (!membership) throw new AgentObservationUnavailableError();
      };
      if (transactionDepth > 0) {
        authorize();
        return agentObservationRepository.record(input);
      }
      return db
        .transaction(() => {
          authorize();
          return agentObservationRepository.record(input);
        })
        .immediate();
    },
    executeSetActorAttribute: (actorPrincipalId, envelope) => {
      assertOpen();
      if (transactionDepth > 0) {
        throw new Error("set actor attribute command cannot run inside a repository transaction");
      }
      return campaignCommandWriteOperations.executeSetActorAttribute(actorPrincipalId, envelope);
    },
    executeInitializeActorResource: (actorPrincipalId, envelope) => {
      assertOpen();
      if (transactionDepth > 0) {
        throw new Error("initialize actor resource command cannot run inside a repository transaction");
      }
      return campaignCommandWriteOperations.executeInitializeActorResource(actorPrincipalId, envelope);
    },
    executeRollActorDice: (actorPrincipalId, envelope) => {
      assertOpen();
      if (transactionDepth > 0) {
        throw new Error("roll actor dice command cannot run inside a repository transaction");
      }
      return diceRepository.executeRollActorDice(actorPrincipalId, envelope);
    },
    executeRollActorDiceForVisibleCharacter: (actorPrincipalId, envelope, binding) => {
      assertOpen();
      if (transactionDepth > 0) {
        throw new Error("visible-character dice command cannot run inside a repository transaction");
      }
      return diceRepository.executeRollActorDiceForVisibleCharacter(actorPrincipalId, envelope, binding);
    },
    createCharacter: (input) => {
      assertOpen();
      return createCharacterSync(db, dependencies, input);
    },
    createLoreEntry: (input) => {
      assertOpen();
      return createLoreEntrySync(db, dependencies, input);
    },
    updateHarnessSettings: (patch) => {
      assertOpen();
      return updateHarnessSettingsSync(db, dependencies.clock, patch);
    },
    updateSessionContextSource: (sessionId, sourceOfTruth) => {
      assertOpen();
      return updateSessionContextSourceSync(db, dependencies.clock, sessionId, sourceOfTruth);
    },
    getSession: (id) => {
      assertOpen();
      return getSessionSync(db, id);
    },
    transitionSession: (id, state, reason) => {
      assertOpen();
      return transitionSessionSync(db, dependencies.clock, id, state, reason);
    },
    addConsentEvent: (sessionId, scope, granted, note) => {
      assertOpen();
      return addConsentEventSync(db, dependencies, sessionId, scope, granted, note);
    },
    transaction: <T>(callback: SynchronousCallback<T>) => {
      assertOpen();
      transactionDepth += 1;
      try {
        return runTransaction(db, dependencies, callback);
      } finally {
        transactionDepth -= 1;
      }
    },
    stopSession: (id, reason) => {
      assertOpen();
      return runTransaction(db, dependencies, (unitOfWork) => stopSessionSync(unitOfWork, id, reason));
    },
    databaseDirectory: () => resolvedDataDir,
    close: () => {
      if (closed) return;
      db.close();
      closed = true;
    },
  };
  try {
    return {
      repository,
      privateExtension: createPrivateExtension?.(db, assertOpen),
    };
  } catch (error) {
    repository.close();
    throw error;
  }
}

export function createRepository(options: CreateRepositoryOptions = {}): Repository {
  return createRepositoryComposition(options).repository;
}

/** @internal Test fixture seam; skips only current-schema validation on the owned database. */
export function createRepositoryForCorruptionTests(options: CreateRepositoryOptions = {}): Repository {
  return createRepositoryComposition(options, undefined, openRepositoryDatabaseForCorruptionTests).repository;
}

/** @internal Testing-only fixture seam; the owned database is never exposed. */
export function createRepositoryTestingComposition(
  options: CreateRepositoryOptions,
  createExtension: (db: DeterministicE2EFixtureDatabase) => DeterministicE2EFixtures,
): { repository: Repository; extension: DeterministicE2EFixtures } {
  const composition = createRepositoryComposition(options, (db, assertOpen) => {
    const fixtureDatabase: DeterministicE2EFixtureDatabase = {
      prepare(source) {
        assertOpen();
        const statement = db.prepare(source);
        return {
          get: (...parameters) => statement.get(...parameters),
          run: (...parameters) => {
            statement.run(...parameters);
          },
        };
      },
      immediate(operation) {
        assertOpen();
        db.transaction(operation).immediate();
      },
    };
    return createExtension(fixtureDatabase);
  });
  return { repository: composition.repository, extension: composition.privateExtension! };
}
