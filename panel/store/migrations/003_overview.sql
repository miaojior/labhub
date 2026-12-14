ALTER TABLE cpu_memory_host_samples ADD COLUMN cpu_window_end timestamptz;

CREATE INDEX cpu_memory_host_samples_latest_cpu
    ON cpu_memory_host_samples (timestamp DESC) WHERE cpu_user IS NOT NULL AND observed_seconds > 0;
CREATE INDEX cpu_memory_host_samples_latest_memory
    ON cpu_memory_host_samples (memory_sample_time DESC)
    WHERE memory_total > 0 AND memory_available BETWEEN 0 AND memory_total;

CREATE TABLE server_filesystem_snapshots (
    server_id bigint PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    sampled_at timestamptz NOT NULL,
    filesystems jsonb NOT NULL
);
