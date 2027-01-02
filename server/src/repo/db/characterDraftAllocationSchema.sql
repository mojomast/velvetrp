-- Schema v4: character draft reallocation. An active draft may replace its ability scores with a
-- standard array, point buy or manual allocation. Each replacement is an append-only row keyed by the
-- draft revision it produced; the effective allocation is the newest of creation, reroll and this table.
CREATE TABLE character_draft_allocations_v1 (
      draft_id TEXT NOT NULL REFERENCES character_drafts_v19(id) ON DELETE RESTRICT,
      revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
      allocation_json TEXT NOT NULL CHECK(json_valid(allocation_json) AND json_type(allocation_json)='object'
        AND json_extract(allocation_json,'$.method') IN ('standard-array','point-buy','manual')),
      created_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',created_at)=created_at),
      PRIMARY KEY(draft_id,revision),
      FOREIGN KEY(draft_id,revision) REFERENCES character_draft_revisions_v19(draft_id,revision) DEFERRABLE INITIALLY DEFERRED
    );
CREATE TRIGGER character_draft_allocations_v1_immutable_update BEFORE UPDATE ON character_draft_allocations_v1
      BEGIN SELECT RAISE(ABORT,'character draft allocations are immutable'); END;
CREATE TRIGGER character_draft_allocations_v1_immutable_delete BEFORE DELETE ON character_draft_allocations_v1
      BEGIN SELECT RAISE(ABORT,'character draft allocations are immutable'); END;
CREATE TRIGGER character_draft_allocations_v1_active_only BEFORE INSERT ON character_draft_allocations_v1
      WHEN NOT EXISTS(SELECT 1 FROM character_drafts_v19 draft WHERE draft.id=NEW.draft_id AND draft.status='active' AND draft.revision=NEW.revision)
        OR EXISTS(SELECT 1 FROM character_draft_rerolls_v49 reroll WHERE reroll.draft_id=NEW.draft_id AND reroll.revision=NEW.revision)
      BEGIN SELECT RAISE(ABORT,'character draft allocation must record an active draft revision'); END;
