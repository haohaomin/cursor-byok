ALTER TABLE model_configs ADD COLUMN system_prompt_enabled INTEGER NOT NULL DEFAULT 0
    CHECK (system_prompt_enabled IN (0, 1));
ALTER TABLE model_configs ADD COLUMN system_prompt TEXT NOT NULL DEFAULT ''
    CHECK (length(CAST(system_prompt AS BLOB)) <= 32768);
ALTER TABLE model_configs ADD COLUMN system_prompt_position TEXT NOT NULL DEFAULT 'after'
    CHECK (system_prompt_position IN ('before', 'after'));
