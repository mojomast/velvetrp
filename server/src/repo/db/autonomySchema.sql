-- Schema v2: campaign autonomy and living world state.
CREATE TABLE campaign_autonomy (
      campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
      level TEXT NOT NULL CHECK(level IN ('assisted','autopilot','full')),
      max_beats_per_turn INTEGER NOT NULL CHECK(typeof(max_beats_per_turn)='integer' AND max_beats_per_turn BETWEEN 0 AND 5),
      revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision BETWEEN 0 AND 9007199254740991),
      updated_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',updated_at) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',updated_at)=updated_at)
    );
CREATE TABLE world_effect_commands (
      command_id TEXT PRIMARY KEY CHECK(length(command_id) BETWEEN 1 AND 128 AND command_id NOT GLOB '*[^A-Za-z0-9._:-]*'),
      campaign_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      timeline_id TEXT NOT NULL,
      actor_id TEXT,
      origin TEXT NOT NULL CHECK(origin IN ('player-attempt','director','combat','world-tick','reconcile','gm')),
      source_id TEXT NOT NULL CHECK(length(source_id) BETWEEN 1 AND 256),
      idempotency_key TEXT NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 300),
      request_json TEXT NOT NULL CHECK(json_valid(request_json) AND json_type(request_json)='object'),
      request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
      result_json TEXT NOT NULL CHECK(json_valid(result_json) AND json_type(result_json)='object'),
      occurred_at TEXT NOT NULL CHECK(strftime('%Y-%m-%dT%H:%M:%fZ',occurred_at) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ',occurred_at)=occurred_at),
      UNIQUE(campaign_id,idempotency_key),
      FOREIGN KEY(campaign_id) REFERENCES campaigns(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(campaign_id,session_id) REFERENCES campaign_sessions(campaign_id,session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(campaign_id,actor_id) REFERENCES campaign_actors(campaign_id,id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    );
CREATE TRIGGER world_effect_commands_immutable_update BEFORE UPDATE ON world_effect_commands
      BEGIN SELECT RAISE(ABORT,'world effect commands are immutable'); END;
CREATE TRIGGER world_effect_commands_immutable_delete BEFORE DELETE ON world_effect_commands
      BEGIN SELECT RAISE(ABORT,'world effect commands are immutable'); END;
CREATE TABLE world_facts (
      fact_id TEXT PRIMARY KEY CHECK(length(fact_id) BETWEEN 1 AND 128),
      campaign_id TEXT NOT NULL,
      subject_kind TEXT NOT NULL CHECK(subject_kind IN ('npc','location','item','route','faction','quest','actor','campaign')),
      subject_id TEXT NOT NULL CHECK(length(subject_id) BETWEEN 1 AND 128),
      predicate TEXT NOT NULL CHECK(length(predicate) BETWEEN 1 AND 60 AND predicate NOT GLOB '*[^a-z0-9-]*'),
      value_text TEXT NOT NULL CHECK(length(value_text) BETWEEN 1 AND 300),
      visibility TEXT NOT NULL CHECK(visibility IN ('public','gm')),
      significance TEXT NOT NULL CHECK(significance IN ('minor','major')),
      source_command_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      superseded_by_command_id TEXT,
      superseded_at TEXT,
      CHECK((superseded_at IS NULL)=(superseded_by_command_id IS NULL)),
      FOREIGN KEY(campaign_id) REFERENCES campaigns(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(source_command_id) REFERENCES world_effect_commands(command_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(superseded_by_command_id) REFERENCES world_effect_commands(command_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    );
CREATE UNIQUE INDEX world_facts_active_key ON world_facts(campaign_id,subject_kind,subject_id,predicate) WHERE superseded_at IS NULL;
CREATE TRIGGER world_facts_supersede_once BEFORE UPDATE ON world_facts
      WHEN OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
        OR NEW.fact_id IS NOT OLD.fact_id OR NEW.campaign_id IS NOT OLD.campaign_id
        OR NEW.subject_kind IS NOT OLD.subject_kind OR NEW.subject_id IS NOT OLD.subject_id
        OR NEW.predicate IS NOT OLD.predicate OR NEW.value_text IS NOT OLD.value_text
        OR NEW.visibility IS NOT OLD.visibility OR NEW.significance IS NOT OLD.significance
        OR NEW.source_command_id IS NOT OLD.source_command_id OR NEW.created_at IS NOT OLD.created_at
      BEGIN SELECT RAISE(ABORT,'world facts may only be superseded once'); END;
CREATE TRIGGER world_facts_immutable_delete BEFORE DELETE ON world_facts
      BEGIN SELECT RAISE(ABORT,'world facts are never deleted'); END;
CREATE TABLE world_entity_status (
      campaign_id TEXT NOT NULL,
      entity_kind TEXT NOT NULL CHECK(entity_kind IN ('npc','location','route','shop')),
      entity_id TEXT NOT NULL CHECK(length(entity_id) BETWEEN 1 AND 128),
      status TEXT NOT NULL,
      source_command_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(campaign_id,entity_kind,entity_id),
      CHECK((entity_kind='npc' AND status IN ('alive','dead','captured','fled'))
        OR (entity_kind='location' AND status IN ('intact','damaged','destroyed','closed'))
        OR (entity_kind='route' AND status IN ('open','blocked','destroyed'))
        OR (entity_kind='shop' AND status IN ('open','closed'))),
      FOREIGN KEY(campaign_id) REFERENCES campaigns(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(source_command_id) REFERENCES world_effect_commands(command_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    );
CREATE TABLE world_clocks (
      clock_id TEXT PRIMARY KEY CHECK(length(clock_id) BETWEEN 1 AND 128),
      campaign_id TEXT NOT NULL,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
      segments INTEGER NOT NULL CHECK(typeof(segments)='integer' AND segments BETWEEN 2 AND 12),
      filled INTEGER NOT NULL CHECK(typeof(filled)='integer' AND filled BETWEEN 0 AND segments),
      visibility TEXT NOT NULL CHECK(visibility IN ('public','gm')),
      minutes_per_segment INTEGER CHECK(minutes_per_segment IS NULL OR (typeof(minutes_per_segment)='integer' AND minutes_per_segment BETWEEN 1 AND 43200)),
      carried_minutes INTEGER NOT NULL DEFAULT 0 CHECK(typeof(carried_minutes)='integer' AND carried_minutes >= 0),
      on_complete_text TEXT NOT NULL CHECK(length(on_complete_text) BETWEEN 1 AND 300),
      status TEXT NOT NULL CHECK(status IN ('active','complete','cancelled')),
      source_command_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(campaign_id) REFERENCES campaigns(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(source_command_id) REFERENCES world_effect_commands(command_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    );
CREATE INDEX world_clocks_campaign ON world_clocks(campaign_id,status);
CREATE TABLE world_scheduled_events (
      event_id TEXT PRIMARY KEY CHECK(length(event_id) BETWEEN 1 AND 128),
      campaign_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      due_minutes INTEGER NOT NULL CHECK(typeof(due_minutes)='integer' AND due_minutes >= 0),
      summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 300),
      visibility TEXT NOT NULL CHECK(visibility IN ('public','gm')),
      effects_json TEXT NOT NULL CHECK(json_valid(effects_json) AND json_type(effects_json)='array' AND json_array_length(effects_json) <= 3),
      status TEXT NOT NULL CHECK(status IN ('pending','fired','cancelled')),
      source_command_id TEXT NOT NULL,
      fired_at TEXT,
      CHECK((status='fired')=(fired_at IS NOT NULL)),
      FOREIGN KEY(campaign_id,session_id) REFERENCES campaign_sessions(campaign_id,session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(source_command_id) REFERENCES world_effect_commands(command_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    );
CREATE INDEX world_scheduled_events_due ON world_scheduled_events(campaign_id,session_id,status,due_minutes);
CREATE TABLE turn_attempt_executions (
      command_id TEXT PRIMARY KEY CHECK(length(command_id) BETWEEN 1 AND 128),
      campaign_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      turn_id TEXT NOT NULL UNIQUE,
      ruling_json TEXT NOT NULL CHECK(json_valid(ruling_json) AND json_type(ruling_json)='object' AND length(ruling_json) <= 32768),
      ruling_digest TEXT NOT NULL CHECK(length(ruling_digest)=64 AND ruling_digest NOT GLOB '*[^0-9a-f]*'),
      state TEXT NOT NULL CHECK(state IN ('ruled','committed')),
      result_json TEXT CHECK(result_json IS NULL OR (json_valid(result_json) AND json_type(result_json)='object')),
      result_digest TEXT CHECK(result_digest IS NULL OR (length(result_digest)=64 AND result_digest NOT GLOB '*[^0-9a-f]*')),
      ruled_at TEXT NOT NULL,
      committed_at TEXT,
      CHECK((state='committed')=(result_json IS NOT NULL AND result_digest IS NOT NULL AND committed_at IS NOT NULL)),
      CHECK(state='committed' OR (result_json IS NULL AND result_digest IS NULL AND committed_at IS NULL)),
      FOREIGN KEY(campaign_id,session_id) REFERENCES campaign_sessions(campaign_id,session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(campaign_id,actor_id) REFERENCES campaign_actors(campaign_id,id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
      FOREIGN KEY(campaign_id,turn_id) REFERENCES adventure_turns(campaign_id,id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    );
CREATE TRIGGER turn_attempt_executions_commit_once BEFORE UPDATE ON turn_attempt_executions
      WHEN OLD.state<>'ruled' OR NEW.state<>'committed'
        OR NEW.command_id IS NOT OLD.command_id OR NEW.campaign_id IS NOT OLD.campaign_id
        OR NEW.session_id IS NOT OLD.session_id OR NEW.actor_id IS NOT OLD.actor_id
        OR NEW.turn_id IS NOT OLD.turn_id OR NEW.ruling_json IS NOT OLD.ruling_json
        OR NEW.ruling_digest IS NOT OLD.ruling_digest OR NEW.ruled_at IS NOT OLD.ruled_at
      BEGIN SELECT RAISE(ABORT,'turn attempt executions may only be committed once'); END;
CREATE TRIGGER turn_attempt_executions_immutable_delete BEFORE DELETE ON turn_attempt_executions
      BEGIN SELECT RAISE(ABORT,'turn attempt executions are immutable'); END;
CREATE TABLE campaign_scene_summaries (
      summary_id TEXT PRIMARY KEY CHECK(length(summary_id) BETWEEN 1 AND 128),
      campaign_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      timeline_id TEXT NOT NULL,
      tier TEXT NOT NULL CHECK(tier IN ('scene','arc')),
      first_turn_id TEXT NOT NULL,
      last_turn_id TEXT NOT NULL,
      turn_count INTEGER NOT NULL CHECK(typeof(turn_count)='integer' AND turn_count BETWEEN 1 AND 100000),
      text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 4000),
      created_at TEXT NOT NULL,
      UNIQUE(campaign_id,session_id,tier,last_turn_id),
      FOREIGN KEY(campaign_id,session_id) REFERENCES campaign_sessions(campaign_id,session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    );
