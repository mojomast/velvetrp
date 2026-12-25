-- Schema v3: campaign rewind. Checkpoint world-state snapshots, the records a rewind hides, and a
-- transaction-local restore window that lets a rewind set current-state projections back. Ledgers,
-- receipts and events keep their guards. The window row never outlives the transaction that opens it.
CREATE TABLE campaign_checkpoint_state_snapshots (
      checkpoint_id TEXT NOT NULL REFERENCES campaign_checkpoints(id) ON DELETE CASCADE,
      domain TEXT NOT NULL CHECK(length(domain) BETWEEN 1 AND 80),
      rows_json TEXT NOT NULL CHECK(json_valid(rows_json) AND json_type(rows_json)='array'),
      digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
      PRIMARY KEY(checkpoint_id,domain)
    );
CREATE TRIGGER campaign_checkpoint_state_snapshots_immutable_update BEFORE UPDATE ON campaign_checkpoint_state_snapshots
      BEGIN SELECT RAISE(ABORT,'campaign checkpoint state snapshots are immutable'); END;
CREATE TRIGGER campaign_checkpoint_state_snapshots_immutable_delete BEFORE DELETE ON campaign_checkpoint_state_snapshots
      WHEN EXISTS (SELECT 1 FROM campaign_checkpoints checkpoint WHERE checkpoint.id=OLD.checkpoint_id)
      BEGIN SELECT RAISE(ABORT,'campaign checkpoint state snapshots are immutable'); END;
CREATE TRIGGER campaign_checkpoint_state_snapshots_prevent_replace BEFORE INSERT ON campaign_checkpoint_state_snapshots
      WHEN EXISTS (SELECT 1 FROM campaign_checkpoint_state_snapshots old WHERE old.checkpoint_id=NEW.checkpoint_id AND old.domain=NEW.domain)
      BEGIN SELECT RAISE(ABORT,'campaign checkpoint state snapshots are immutable'); END;
CREATE TABLE campaign_rewound_records (
      campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('quest-journal','reward-bundle','encounter')),
      record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 128),
      PRIMARY KEY(campaign_id,kind,record_id)
    );
CREATE TRIGGER campaign_rewound_records_immutable_update BEFORE UPDATE ON campaign_rewound_records
      BEGIN SELECT RAISE(ABORT,'rewound records are immutable'); END;
CREATE TRIGGER campaign_rewound_records_immutable_delete BEFORE DELETE ON campaign_rewound_records
      WHEN EXISTS (SELECT 1 FROM campaigns campaign WHERE campaign.id=OLD.campaign_id)
      BEGIN SELECT RAISE(ABORT,'rewound records are immutable'); END;
CREATE TABLE campaign_restore_windows (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE
    );
DROP TRIGGER campaign_actor_locations_v28_guard;
CREATE TRIGGER campaign_actor_locations_v28_guard BEFORE UPDATE ON campaign_actor_locations_v28 WHEN NEW.campaign_id<>OLD.campaign_id OR NEW.actor_id<>OLD.actor_id OR NEW.session_id<>OLD.session_id OR NEW.state_revision<>OLD.state_revision+1 OR NEW.updated_at<OLD.updated_at OR NOT EXISTS(SELECT 1 FROM campaign_restore_windows restore WHERE restore.campaign_id=NEW.campaign_id) AND NOT EXISTS(SELECT 1 FROM world_events_v28 WHERE campaign_id=NEW.campaign_id AND session_id=NEW.session_id AND event_type IN ('travelled','actor_location_set') AND occurred_at=NEW.updated_at) BEGIN SELECT RAISE(ABORT,'actor location requires immutable world event'); END;
DROP TRIGGER character_progression_v23_revision_guard;
CREATE TRIGGER character_progression_v23_revision_guard BEFORE UPDATE ON character_progression_v23 WHEN NEW.revision<>OLD.revision+1 OR NEW.campaign_character_id<>OLD.campaign_character_id OR NEW.campaign_id<>OLD.campaign_id OR NEW.sheet_id<>OLD.sheet_id OR NEW.actor_id<>OLD.actor_id OR NEW.profile_id<>OLD.profile_id OR NEW.class_pack_id<>OLD.class_pack_id OR NEW.class_pack_version<>OLD.class_pack_version OR NEW.class_kind<>OLD.class_kind OR NEW.class_definition_id<>OLD.class_definition_id OR NEW.created_at<>OLD.created_at OR (NEW.level<OLD.level AND NOT EXISTS(SELECT 1 FROM campaign_restore_windows restore WHERE restore.campaign_id=OLD.campaign_id)) OR NEW.updated_at<OLD.updated_at BEGIN SELECT RAISE(ABORT,'progression root must advance exactly once without deleveling'); END;
DROP TRIGGER rpg_active_effects_v26_lifecycle_guard;
CREATE TRIGGER rpg_active_effects_v26_lifecycle_guard BEFORE UPDATE ON rpg_active_effects_v26
      WHEN NEW.effect_id<>OLD.effect_id OR NEW.campaign_id<>OLD.campaign_id OR NEW.actor_id<>OLD.actor_id OR NEW.command_id<>OLD.command_id OR NEW.resulting_revision<>OLD.resulting_revision OR NEW.applied_at<>OLD.applied_at OR NEW.state_revision<>OLD.state_revision+1 OR NEW.updated_at<OLD.updated_at OR NOT EXISTS(SELECT 1 FROM campaign_restore_windows restore WHERE restore.campaign_id=OLD.campaign_id) AND (NEW.last_lifecycle_event_id IS NULL OR NOT EXISTS(SELECT 1 FROM rpg_effect_lifecycle_events_v26 event WHERE event.lifecycle_event_id=NEW.last_lifecycle_event_id AND event.effect_id=NEW.effect_id AND event.campaign_id=NEW.campaign_id AND event.actor_id=NEW.actor_id AND event.occurred_at=NEW.updated_at AND ((NOT (NEW.remaining_rounds IS OLD.remaining_rounds) AND event.lifecycle_kind='duration_advanced') OR (NEW.remaining_rounds IS OLD.remaining_rounds AND NEW.status<>OLD.status AND event.lifecycle_kind IN ('removed','concentration_replaced'))))
     ) BEGIN SELECT RAISE(ABORT,'active effects advance only from an immutable lifecycle event'); END;
DROP TRIGGER story_node_state_v34_guard_update;
CREATE TRIGGER story_node_state_v34_guard_update BEFORE UPDATE ON story_node_state_v34
      WHEN NEW.campaign_id<>OLD.campaign_id OR NEW.storyline_id<>OLD.storyline_id OR NEW.node_id<>OLD.node_id
        OR NOT EXISTS(SELECT 1 FROM campaign_restore_windows restore WHERE restore.campaign_id=OLD.campaign_id) AND (NOT ((OLD.status='hidden' AND NEW.status='revealed') OR (OLD.status='revealed' AND NEW.status='resolved'))
        OR NOT EXISTS(SELECT 1 FROM story_commands_v34 command WHERE command.campaign_id=NEW.campaign_id AND command.storyline_id=NEW.storyline_id
          AND command.command_id=NEW.last_command_id AND command.command_type=CASE NEW.status WHEN 'revealed' THEN 'reveal-node' ELSE 'resolve-node' END
          AND json_extract(command.canonical_request_json,'$.targetId')=NEW.node_id AND command.created_at=NEW.updated_at)
        OR (NEW.status IN ('revealed','resolved') AND EXISTS(SELECT 1 FROM story_edges_v34 edge JOIN story_node_state_v34 required
          ON required.campaign_id=edge.campaign_id AND required.storyline_id=edge.storyline_id AND required.node_id=edge.from_node_id
          WHERE edge.campaign_id=NEW.campaign_id AND edge.storyline_id=NEW.storyline_id AND edge.to_node_id=NEW.node_id
            AND edge.kind='requires' AND required.status<>'resolved'))
        OR (NEW.status='revealed' AND (SELECT count(*) FROM story_edges_v34 edge JOIN story_node_state_v34 contributor
          ON contributor.campaign_id=edge.campaign_id AND contributor.storyline_id=edge.storyline_id AND contributor.node_id=edge.from_node_id
          WHERE edge.campaign_id=NEW.campaign_id AND edge.storyline_id=NEW.storyline_id AND edge.to_node_id=NEW.node_id
            AND contributor.status='resolved') < (SELECT node.reveal_threshold FROM story_nodes_v34 node
              WHERE node.campaign_id=NEW.campaign_id AND node.storyline_id=NEW.storyline_id AND node.node_id=NEW.node_id))
     ) BEGIN SELECT RAISE(ABORT,'story node state transition provenance is invalid'); END;
DROP TRIGGER quest_reward_claims_v33_immutable_delete;
CREATE TRIGGER quest_reward_claims_v33_immutable_delete BEFORE DELETE ON quest_reward_claims_v33 WHEN NOT EXISTS(SELECT 1 FROM campaign_restore_windows restore WHERE restore.campaign_id=OLD.campaign_id) BEGIN SELECT RAISE(ABORT,'quest claims are immutable'); END;
DROP TRIGGER story_discoveries_v34_immutable_delete;
CREATE TRIGGER story_discoveries_v34_immutable_delete BEFORE DELETE ON story_discoveries_v34 WHEN NOT EXISTS(SELECT 1 FROM campaign_restore_windows restore WHERE restore.campaign_id=OLD.campaign_id) BEGIN SELECT RAISE(ABORT,'story discoveries are immutable'); END;
DROP TRIGGER story_plot_point_answers_v34_immutable_delete;
CREATE TRIGGER story_plot_point_answers_v34_immutable_delete BEFORE DELETE ON story_plot_point_answers_v34 WHEN NOT EXISTS(SELECT 1 FROM campaign_restore_windows restore WHERE restore.campaign_id=OLD.campaign_id) BEGIN SELECT RAISE(ABORT,'story plot point answers are immutable'); END;
DROP TRIGGER character_level_advancements_v23_immutable_delete;
CREATE TRIGGER character_level_advancements_v23_immutable_delete BEFORE DELETE ON character_level_advancements_v23 WHEN NOT EXISTS(SELECT 1 FROM character_progression_v23 root JOIN campaign_restore_windows restore ON restore.campaign_id=root.campaign_id WHERE root.campaign_character_id=OLD.campaign_character_id) BEGIN SELECT RAISE(ABORT,'level advancements are immutable'); END;
DROP TRIGGER character_known_powers_v23_immutable_delete;
CREATE TRIGGER character_known_powers_v23_immutable_delete BEFORE DELETE ON character_known_powers_v23 WHEN NOT EXISTS(SELECT 1 FROM character_progression_v23 root JOIN campaign_restore_windows restore ON restore.campaign_id=root.campaign_id WHERE root.campaign_character_id=OLD.campaign_character_id) BEGIN SELECT RAISE(ABORT,'known powers are immutable'); END;
DROP TRIGGER character_known_power_sources_v24_immutable_delete;
CREATE TRIGGER character_known_power_sources_v24_immutable_delete BEFORE DELETE ON character_known_power_sources_v24 WHEN NOT EXISTS(SELECT 1 FROM character_progression_v23 root JOIN campaign_restore_windows restore ON restore.campaign_id=root.campaign_id WHERE root.campaign_character_id=OLD.campaign_character_id) BEGIN SELECT RAISE(ABORT,'known power provenance is immutable'); END;
DROP TRIGGER character_known_options_v25_immutable_delete;
CREATE TRIGGER character_known_options_v25_immutable_delete BEFORE DELETE ON character_known_options_v25 WHEN NOT EXISTS(SELECT 1 FROM character_progression_v23 root JOIN campaign_restore_windows restore ON restore.campaign_id=root.campaign_id WHERE root.campaign_character_id=OLD.campaign_character_id) BEGIN SELECT RAISE(ABORT,'known options are immutable'); END;
