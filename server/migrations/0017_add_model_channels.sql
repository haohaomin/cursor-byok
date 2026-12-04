CREATE TABLE model_channels (
    channel_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    sort_order INTEGER NOT NULL CHECK(sort_order >= 0),
    model_type TEXT NOT NULL CHECK(model_type IN ('openai', 'anthropic')),
    base_url TEXT NOT NULL,
    use_full_url INTEGER NOT NULL CHECK(use_full_url IN (0, 1)),
    api_key TEXT NOT NULL,
    openai_endpoint TEXT NOT NULL,
    custom_headers_enabled INTEGER NOT NULL CHECK(custom_headers_enabled IN (0, 1)),
    custom_headers_json TEXT NOT NULL CHECK(json_valid(custom_headers_json)),
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE model_channel_members (
    model_hash TEXT PRIMARY KEY NOT NULL REFERENCES model_configs(model_hash)
        ON UPDATE CASCADE ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES model_channels(channel_id) ON DELETE CASCADE
);
CREATE INDEX model_channel_members_by_channel ON model_channel_members(channel_id);

CREATE TABLE model_channel_selection (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK(singleton = 1),
    mode TEXT NOT NULL CHECK(mode IN ('all', 'none', 'channel')),
    channel_id TEXT REFERENCES model_channels(channel_id),
    CHECK((mode = 'channel' AND channel_id IS NOT NULL)
       OR (mode IN ('all', 'none') AND channel_id IS NULL))
);
INSERT INTO model_channel_selection(singleton, mode, channel_id) VALUES (1, 'all', NULL);
