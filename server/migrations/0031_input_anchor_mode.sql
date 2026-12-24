-- An input can set a different mode from its parent, or have no parent turn.
-- Existing anchors do not record which mode the user selected.
ALTER TABLE input_anchors ADD COLUMN initial_mode INTEGER;
