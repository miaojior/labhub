-- Existing raw partitions retain their original samples. Only the new rows
-- carry window metadata. No data rewrite or historical index build is needed.
ALTER TABLE network_connections ADD COLUMN bucketed boolean NOT NULL DEFAULT false;
ALTER TABLE cpu_memory_process_samples ADD COLUMN bucketed boolean NOT NULL DEFAULT false;

ALTER TABLE gpu_process_samples
    ADD COLUMN bucketed boolean NOT NULL DEFAULT false,
    ADD COLUMN present_at_end boolean,
    ADD COLUMN last_memory_used bigint;

ALTER TABLE gpu_device_samples
    ADD COLUMN bucketed boolean NOT NULL DEFAULT false,
    ADD COLUMN sampled_at timestamptz,
    ADD COLUMN memory_sampled_at timestamptz,
    ADD COLUMN last_memory_used bigint;

-- Partial-hour queries need the original per-frame attribution and peaks.
-- Keep these small rollups for the detail lifetime only.
CREATE TABLE gpu_device_minutes (LIKE gpu_device_hourly INCLUDING INDEXES);
CREATE TABLE gpu_user_minutes (LIKE gpu_user_hourly INCLUDING INDEXES);
CREATE TABLE cpu_memory_user_minutes (LIKE cpu_memory_user_hourly INCLUDING INDEXES);
ALTER TABLE gpu_device_minutes RENAME COLUMN hour TO minute;
ALTER TABLE gpu_user_minutes RENAME COLUMN hour TO minute;
ALTER TABLE cpu_memory_user_minutes RENAME COLUMN hour TO minute;
CREATE INDEX ON gpu_device_minutes (minute);
CREATE INDEX ON gpu_user_minutes (minute);
CREATE INDEX ON cpu_memory_user_minutes (minute);
