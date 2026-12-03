CREATE TABLE model_aliases (
    alias_id TEXT NOT NULL PRIMARY KEY,
    display_name TEXT NOT NULL CHECK(length(trim(display_name)) > 0),
    description TEXT NOT NULL,
    sort_order INTEGER NOT NULL CHECK(sort_order >= 0),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
    sticky INTEGER NOT NULL CHECK(sticky IN (0, 1)),
    return_mode TEXT NOT NULL CHECK(return_mode IN ('new_sessions', 'immediate')),
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE model_alias_targets (
    target_id TEXT NOT NULL PRIMARY KEY,
    alias_id TEXT NOT NULL REFERENCES model_aliases(alias_id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL CHECK(sort_order >= 0),
    enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
    source_type TEXT NOT NULL CHECK(source_type IN ('api', 'plugin')),
    model_hash TEXT REFERENCES model_configs(model_hash) ON UPDATE CASCADE ON DELETE SET NULL,
    plugin_model_id TEXT,
    CHECK((source_type = 'api' AND plugin_model_id IS NULL)
       OR (source_type = 'plugin' AND model_hash IS NULL AND plugin_model_id IS NOT NULL AND length(plugin_model_id) > 0)),
    UNIQUE(alias_id, target_id),
    UNIQUE(alias_id, sort_order),
    UNIQUE(alias_id, model_hash),
    UNIQUE(alias_id, plugin_model_id)
);
-- Used by source edits/deletions to retain each group's membership.
CREATE INDEX model_alias_targets_api ON model_alias_targets(model_hash) WHERE model_hash IS NOT NULL;

CREATE TABLE model_alias_preferences (
    conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
    alias_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY(conversation_id, alias_id),
    FOREIGN KEY(alias_id, target_id) REFERENCES model_alias_targets(alias_id, target_id) ON DELETE CASCADE
);
CREATE INDEX model_alias_preferences_target ON model_alias_preferences(alias_id, target_id);

-- Historical identities survive group/target deletion; statistics cleanup owns
-- these rows through llm_calls. Credentials never enter this relation.
CREATE TABLE model_alias_calls (
    call_id TEXT NOT NULL PRIMARY KEY REFERENCES llm_calls(call_id) ON DELETE CASCADE,
    group_call_id TEXT NOT NULL,
    alias_id TEXT NOT NULL,
    alias_name TEXT NOT NULL,
    target_id TEXT NOT NULL,
    attempt_index INTEGER NOT NULL CHECK(attempt_index >= 0)
);
CREATE INDEX model_alias_calls_group ON model_alias_calls(alias_id, group_call_id);
