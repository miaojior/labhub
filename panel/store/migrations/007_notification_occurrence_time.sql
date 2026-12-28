ALTER TABLE notifications
    ADD COLUMN occurred_at timestamptz;

UPDATE notifications
SET occurred_at = last_at;

ALTER TABLE notifications
    ALTER COLUMN occurred_at SET NOT NULL,
    ALTER COLUMN first_at DROP NOT NULL,
    ALTER COLUMN last_at DROP NOT NULL;

DROP INDEX notifications_last_at;

CREATE INDEX notifications_occurred_at
    ON notifications (occurred_at DESC, id DESC);
