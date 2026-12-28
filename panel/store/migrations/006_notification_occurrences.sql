ALTER TABLE notifications
    DROP CONSTRAINT notifications_source_server_id_component_code_key;

ALTER TABLE notifications
    ADD COLUMN occurrence_id text;

UPDATE notifications
SET occurrence_id = 'legacy-' || id::text
WHERE occurrence_id IS NULL;

ALTER TABLE notifications
    ALTER COLUMN occurrence_id SET NOT NULL;

CREATE UNIQUE INDEX notifications_occurrence_id ON notifications (occurrence_id);
