CREATE TABLE notifications (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source text NOT NULL,
    server_id bigint REFERENCES servers(id) ON DELETE CASCADE,
    component text NOT NULL,
    code text NOT NULL,
    severity text NOT NULL CHECK (severity IN ('warning', 'error')),
    first_at timestamptz NOT NULL,
    last_at timestamptz NOT NULL CHECK (last_at >= first_at),
    UNIQUE NULLS NOT DISTINCT (source, server_id, component, code)
);

CREATE INDEX notifications_last_at ON notifications (last_at DESC, id DESC);
