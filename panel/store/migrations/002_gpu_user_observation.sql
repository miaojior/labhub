ALTER TABLE gpu_user_hourly
    ADD COLUMN core_observed_seconds double precision,
    ADD COLUMN bandwidth_observed_seconds double precision;
