CREATE TABLE servers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    uuid uuid NOT NULL UNIQUE,
    display_name text NOT NULL,
    last_seen timestamptz NOT NULL
);

CREATE TABLE user_accounts (
    server_id bigint NOT NULL REFERENCES servers,
    uid bigint NOT NULL,
    valid_from timestamptz NOT NULL,
    name text NOT NULL,
    PRIMARY KEY(server_id, uid, valid_from)
);

CREATE TABLE executables (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    exe text NOT NULL,
    cmdline text NOT NULL
);

-- A bounded index entry for complete Linux command lines exceeding the B-tree limit.
CREATE FUNCTION icps_program_key(text, text, text) RETURNS bytea
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN sha256(convert_to(length($1)::text || ':' || $1 ||
                             length($2)::text || ':' || $2 || $3, 'UTF8'));

CREATE UNIQUE INDEX executables_key ON executables(icps_program_key(name, exe, cmdline));

CREATE TABLE gpu_devices (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    server_id bigint NOT NULL REFERENCES servers,
    uuid text NOT NULL,
    name text NOT NULL,
    memory_total bigint,
    UNIQUE(server_id, uuid)
);

CREATE TABLE daily_partitions (
    table_name text NOT NULL,
    partition_name text NOT NULL,
    end_at timestamptz NOT NULL,
    PRIMARY KEY(table_name, partition_name)
);

CREATE FUNCTION icps_unmap_ip(inet) RETURNS inet
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    RETURN CASE WHEN $1 <<= '::ffff:0:0/96'::inet
        THEN '0.0.0.0'::inet + ($1 - '::ffff:0:0'::inet)
        ELSE $1 END;

CREATE FUNCTION icps_ip_family(smallint, inet) RETURNS smallint
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    RETURN (CASE WHEN $2 <<= '::ffff:0:0/96'::inet THEN 2 ELSE $1 END)::smallint;

CREATE FUNCTION icps_ip_scope(inet) RETURNS smallint
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
        SELECT (CASE
            WHEN ip IS NULL THEN 0
            WHEN ip <<= ANY (ARRAY[
                '192.0.0.9/32','192.0.0.10/32','64:ff9b::/96','2001:1::1/128',
                '2001:1::2/128','2001:1::3/128','2001:3::/32','2001:4:112::/48',
                '2001:20::/28','2001:30::/28'
            ]::inet[]) THEN 1
            WHEN ip <<= ANY (ARRAY[
                '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8',
                '169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24',
                '192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24',
                '203.0.113.0/24','224.0.0.0/4','240.0.0.0/4',
                '2001::/23','2001:db8::/32','2002::/16','3fff::/20'
            ]::inet[]) THEN 2
            WHEN family(ip) = 6 AND NOT ip <<= '2000::/3'::inet THEN 2
            ELSE 1 END)::smallint
        FROM (SELECT icps_unmap_ip($1) AS ip) AS normalized
    $$;

CREATE TABLE network_connections (
    server_id bigint NOT NULL REFERENCES servers,
    timestamp timestamptz NOT NULL,
    uid bigint NOT NULL,
    pid integer,
    ppid integer,
    gppid integer,
    exe_id bigint REFERENCES executables,
    pexe_id bigint REFERENCES executables,
    gpexe_id bigint REFERENCES executables,
    family smallint NOT NULL,
    protocol smallint NOT NULL,
    laddr inet,
    raddr inet,
    lport integer NOT NULL,
    rport integer NOT NULL,
    netns bigint NOT NULL,
    domain text,
    send_bytes bigint NOT NULL CHECK (send_bytes >= 0),
    recv_bytes bigint NOT NULL CHECK (recv_bytes >= 0),
    send_ops bigint NOT NULL CHECK (send_ops >= 0),
    recv_ops bigint NOT NULL CHECK (recv_ops >= 0)
) PARTITION BY LIST(server_id);

CREATE TABLE network_hourly (
    server_id bigint NOT NULL REFERENCES servers,
    hour timestamptz NOT NULL,
    uid bigint NOT NULL,
    family smallint NOT NULL,
    address_scope smallint NOT NULL,
    send_bytes bigint NOT NULL,
    recv_bytes bigint NOT NULL,
    PRIMARY KEY(server_id, hour, uid, family, address_scope)
) PARTITION BY LIST(server_id);

CREATE TABLE gpu_device_samples (
    server_id bigint NOT NULL REFERENCES servers,
    timestamp timestamptz NOT NULL,
    gpu_id bigint NOT NULL REFERENCES gpu_devices,
    gpu_index integer NOT NULL,
    observed_seconds double precision NOT NULL,
    memory_used bigint,
    gpu_utilization smallint,
    memory_utilization smallint,
    encoder_utilization smallint,
    decoder_utilization smallint,
    process_count integer
) PARTITION BY LIST(server_id);

CREATE TABLE gpu_process_samples (
    server_id bigint NOT NULL REFERENCES servers,
    timestamp timestamptz NOT NULL,
    gpu_id bigint NOT NULL REFERENCES gpu_devices,
    uid bigint NOT NULL,
    pid integer NOT NULL,
    process_start_time timestamptz,
    exe_id bigint REFERENCES executables,
    memory_used bigint,
    sm_utilization smallint,
    memory_utilization smallint,
    encoder_utilization smallint,
    decoder_utilization smallint
) PARTITION BY LIST(server_id);

CREATE TABLE gpu_device_hourly (
    server_id bigint NOT NULL REFERENCES servers,
    hour timestamptz NOT NULL,
    gpu_id bigint NOT NULL REFERENCES gpu_devices,
    observed_seconds double precision NOT NULL,
    occupied_seconds double precision,
    idle_seconds double precision,
    occupancy_observed_seconds double precision,
    gpu_utilization_integral double precision,
    gpu_utilization_seconds double precision,
    memory_utilization_integral double precision,
    memory_utilization_seconds double precision,
    memory_used_integral double precision,
    memory_used_seconds double precision,
    encoder_utilization_integral double precision,
    encoder_utilization_seconds double precision,
    decoder_utilization_integral double precision,
    decoder_utilization_seconds double precision,
    memory_used_max bigint,
    PRIMARY KEY(server_id, hour, gpu_id)
) PARTITION BY LIST(server_id);

CREATE TABLE gpu_user_hourly (
    server_id bigint NOT NULL REFERENCES servers,
    hour timestamptz NOT NULL,
    gpu_id bigint NOT NULL REFERENCES gpu_devices,
    uid bigint NOT NULL,
    occupied_seconds double precision NOT NULL,
    memory_equivalent_seconds double precision NOT NULL,
    core_equivalent_seconds double precision,
    bandwidth_equivalent_seconds double precision,
    memory_used_integral double precision NOT NULL,
    memory_used_max bigint NOT NULL,
    encoder_utilization_integral double precision,
    decoder_utilization_integral double precision,
    PRIMARY KEY(server_id, hour, uid, gpu_id)
) PARTITION BY LIST(server_id);

CREATE TABLE cpu_memory_host_samples (
    server_id bigint NOT NULL REFERENCES servers,
    timestamp timestamptz NOT NULL,
    observed_seconds double precision NOT NULL,
    cpu_count integer,
    cpu_user bigint,
    cpu_system bigint,
    cpu_nice bigint,
    cpu_idle bigint,
    cpu_iowait bigint,
    cpu_irq bigint,
    cpu_softirq bigint,
    cpu_steal bigint,
    memory_sample_time timestamptz,
    memory_observed_seconds double precision,
    memory_total bigint,
    memory_available bigint,
    memory_free bigint,
    memory_cached bigint,
    memory_buffers bigint,
    swap_total bigint,
    swap_free bigint
) PARTITION BY LIST(server_id);

CREATE TABLE cpu_memory_process_samples (
    server_id bigint NOT NULL REFERENCES servers,
    timestamp timestamptz NOT NULL,
    uid bigint NOT NULL,
    pid integer NOT NULL,
    process_start_time timestamptz,
    exe_id bigint REFERENCES executables,
    observed_seconds double precision NOT NULL,
    cpu_user bigint,
    cpu_system bigint,
    thread_count_max integer,
    memory_sample_time timestamptz,
    memory_observed_seconds double precision,
    memory_pss bigint,
    swap_pss bigint
) PARTITION BY LIST(server_id);

CREATE TABLE cpu_memory_host_hourly (
    server_id bigint NOT NULL REFERENCES servers,
    hour timestamptz NOT NULL,
    observed_seconds double precision,
    cpu_user bigint,
    cpu_system bigint,
    cpu_nice bigint,
    cpu_idle bigint,
    cpu_iowait bigint,
    cpu_irq bigint,
    cpu_softirq bigint,
    cpu_steal bigint,
    memory_observed_seconds double precision,
    memory_total_integral double precision,
    memory_used_integral double precision,
    memory_used_max bigint,
    swap_observed_seconds double precision,
    swap_total_integral double precision,
    swap_used_integral double precision,
    swap_used_max bigint,
    PRIMARY KEY(server_id, hour)
) PARTITION BY LIST(server_id);

CREATE TABLE cpu_memory_user_hourly (
    server_id bigint NOT NULL REFERENCES servers,
    hour timestamptz NOT NULL,
    uid bigint NOT NULL,
    cpu_user bigint,
    cpu_system bigint,
    memory_observed_seconds double precision,
    memory_pss_integral double precision,
    memory_pss_max bigint,
    swap_observed_seconds double precision,
    swap_pss_integral double precision,
    swap_pss_max bigint,
    PRIMARY KEY(server_id, hour, uid)
) PARTITION BY LIST(server_id);

CREATE TABLE disk_home_samples (
    server_id bigint NOT NULL REFERENCES servers,
    timestamp timestamptz NOT NULL,
    uid bigint NOT NULL,
    home_path text NOT NULL,
    used_bytes bigint NOT NULL CHECK (used_bytes >= 0),
    PRIMARY KEY(server_id, timestamp, uid)
) PARTITION BY LIST(server_id);

CREATE TABLE disk_home_hourly (
    server_id bigint NOT NULL REFERENCES servers,
    hour timestamptz NOT NULL,
    uid bigint NOT NULL,
    home_path text,
    min_bytes bigint NOT NULL,
    max_bytes bigint NOT NULL,
    sum_bytes bigint NOT NULL,
    sample_count integer NOT NULL,
    PRIMARY KEY(server_id, hour, uid)
) PARTITION BY LIST(server_id);

CREATE INDEX network_connections_time ON network_connections USING brin(timestamp);
CREATE INDEX network_connections_user ON network_connections(uid, timestamp);
CREATE INDEX network_connections_remote ON network_connections(raddr, uid, timestamp) INCLUDE (family, send_bytes, recv_bytes);
CREATE INDEX gpu_device_samples_time ON gpu_device_samples USING brin(timestamp);
CREATE INDEX gpu_device_samples_card ON gpu_device_samples(gpu_id, timestamp);
CREATE INDEX gpu_process_samples_time ON gpu_process_samples USING brin(timestamp);
CREATE INDEX gpu_process_samples_user ON gpu_process_samples(uid, timestamp, gpu_id);
CREATE INDEX cpu_memory_host_samples_time ON cpu_memory_host_samples USING brin(timestamp);
CREATE INDEX cpu_memory_process_samples_time ON cpu_memory_process_samples USING brin(timestamp);
CREATE INDEX cpu_memory_process_samples_user ON cpu_memory_process_samples(uid, timestamp);
