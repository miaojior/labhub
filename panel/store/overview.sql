SELECT s.id::text AS server_id, s.display_name, s.last_seen, s.last_seen >= $1::timestamptz AS online,
       to_jsonb(cpu) AS cpu, to_jsonb(memory) AS memory,
       fs.sampled_at AS filesystems_sampled_at, coalesce(fs.filesystems, '[]'::jsonb) AS filesystems,
       coalesce(gpu.cards, '[]'::jsonb) AS gpus
FROM servers s
LEFT JOIN server_filesystem_snapshots fs ON fs.server_id = s.id AND fs.sampled_at <= $2::timestamptz
LEFT JOIN LATERAL (
    SELECT latest.window_start, latest.window_start + interval '1 minute' AS window_end,
           least(60, totals.observed_seconds) AS observed_seconds,
           100 * totals.busy / nullif(totals.busy + totals.idle, 0) AS utilization_percent
    FROM (
        SELECT date_trunc('minute', h.timestamp, 'UTC') AS window_start
        FROM cpu_memory_host_samples h
        WHERE h.server_id = s.id AND h.timestamp < $3::timestamptz AND h.cpu_user IS NOT NULL AND h.observed_seconds > 0
          AND coalesce(h.cpu_window_end, h.timestamp + interval '1 minute')
              <= date_trunc('minute', h.timestamp, 'UTC') + interval '1 minute'
          AND (h.cpu_window_end IS NOT NULL OR h.observed_seconds <= 61)
        ORDER BY h.timestamp DESC LIMIT 1
    ) latest
    CROSS JOIN LATERAL (
        SELECT sum(h.observed_seconds) AS observed_seconds,
               sum(h.cpu_user::numeric + h.cpu_system + h.cpu_nice + h.cpu_irq + h.cpu_softirq + h.cpu_steal) AS busy,
               sum(h.cpu_idle::numeric + h.cpu_iowait) AS idle
        FROM cpu_memory_host_samples h
        WHERE h.server_id = s.id AND h.cpu_user IS NOT NULL AND h.observed_seconds > 0
          AND h.timestamp >= latest.window_start AND h.timestamp < latest.window_start + interval '1 minute'
          AND coalesce(h.cpu_window_end, h.timestamp + interval '1 minute') <= latest.window_start + interval '1 minute'
          AND (h.cpu_window_end IS NOT NULL OR h.observed_seconds <= 61)
    ) totals
) cpu ON true
LEFT JOIN LATERAL (
    SELECT h.memory_sample_time AS sampled_at, (h.memory_total - h.memory_available)::text AS used_bytes,
           h.memory_total::text AS total_bytes, 100.0 * (h.memory_total - h.memory_available) / h.memory_total AS used_percent
    FROM cpu_memory_host_samples h
    WHERE h.server_id = s.id AND h.timestamp <= $2::timestamptz AND h.memory_sample_time <= $2::timestamptz
      AND h.memory_total > 0 AND h.memory_available BETWEEN 0 AND h.memory_total
    ORDER BY h.memory_sample_time DESC LIMIT 1
) memory ON true
LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object(
        'gpu_id', d.id::text, 'uuid', d.uuid, 'index', latest.gpu_index, 'name', d.name,
        'window_start', latest.window_start, 'window_end', latest.window_start + interval '1 minute',
        'sampled_at', latest.sampled_at, 'memory_sampled_at', metrics.memory_sampled_at,
        'observed_seconds', least(60, metrics.observed_seconds),
        'memory_used_bytes', metrics.memory_used::text, 'memory_total_bytes', d.memory_total::text,
        'memory_used_percent', CASE WHEN metrics.memory_used <= d.memory_total THEN
            100.0 * metrics.memory_used / nullif(d.memory_total, 0) END,
        'gpu_core_utilization_percent', metrics.core_percent,
        'gpu_bandwidth_utilization_percent', metrics.bandwidth_percent,
        'occupants', CASE WHEN s.last_seen >= $1::timestamptz
              AND latest.sampled_at > $3::timestamptz - interval '1 minute'
              AND (latest.process_count = 0 OR occupants.process_count > 0)
            THEN jsonb_build_object(
                'complete', coalesce(latest.process_count = occupants.process_count, false),
                'users', coalesce(occupants.users, '[]'::jsonb)
            ) END
    ) ORDER BY latest.gpu_index NULLS LAST, d.id) AS cards
    FROM gpu_devices d
    LEFT JOIN LATERAL (
        -- A sample ending at the boundary describes time in the preceding minute.
        SELECT g.gpu_index, g.process_count, g.bucketed, g.timestamp AS detail_time,
               coalesce(g.sampled_at,g.timestamp) AS sampled_at,
               g.memory_sampled_at, g.last_memory_used,
               CASE WHEN g.bucketed THEN g.timestamp
                    ELSE date_trunc('minute', g.timestamp - interval '1 microsecond', 'UTC') END AS window_start
        FROM gpu_device_samples g
        WHERE g.server_id = s.id AND g.gpu_id = d.id AND g.timestamp <= $3::timestamptz
          AND (NOT g.bucketed OR g.timestamp < $3::timestamptz)
        ORDER BY g.timestamp DESC, g.bucketed DESC LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
        SELECT m.observed_seconds,
               m.gpu_utilization_integral / nullif(m.gpu_utilization_seconds,0) AS core_percent,
               m.memory_utilization_integral / nullif(m.memory_utilization_seconds,0) AS bandwidth_percent,
               latest.last_memory_used AS memory_used, latest.memory_sampled_at
        FROM gpu_device_minutes m
        WHERE latest.bucketed AND m.server_id=s.id AND m.gpu_id=d.id AND m.minute=latest.window_start
        UNION ALL
        SELECT coalesce(sum(seconds), 0) AS observed_seconds,
               sum(gpu_utilization * seconds) / nullif(sum(seconds) FILTER (WHERE gpu_utilization IS NOT NULL), 0) AS core_percent,
               sum(memory_utilization * seconds) / nullif(sum(seconds) FILTER (WHERE memory_utilization IS NOT NULL), 0) AS bandwidth_percent,
               (array_agg(memory_used ORDER BY timestamp DESC) FILTER (WHERE memory_used IS NOT NULL))[1] AS memory_used,
               max(timestamp) FILTER (WHERE memory_used IS NOT NULL) AS memory_sampled_at
        FROM (
            SELECT g.timestamp, g.memory_used, g.gpu_utilization, g.memory_utilization,
                   least(g.observed_seconds, extract(epoch FROM (g.timestamp - latest.window_start))::double precision) AS seconds
            FROM gpu_device_samples g
            WHERE NOT latest.bucketed AND NOT g.bucketed AND g.server_id = s.id AND g.gpu_id = d.id
              AND g.timestamp > latest.window_start AND g.timestamp <= latest.window_start + interval '1 minute'
        ) frames HAVING NOT latest.bucketed
    ) metrics ON true
    LEFT JOIN LATERAL (
        SELECT coalesce(sum(u.process_count), 0) AS process_count,
               jsonb_agg(jsonb_build_object('uid', u.uid, 'username', account.name, 'memory_used_bytes', u.memory_used::text)
                   ORDER BY u.memory_used DESC NULLS LAST, u.uid) AS users
        FROM (
            SELECT p.uid, count(*) AS process_count,
                   CASE WHEN latest.bucketed THEN
                       CASE WHEN count(p.last_memory_used) = count(*) THEN sum(p.last_memory_used) END
                       WHEN count(p.memory_used) = count(*) THEN sum(p.memory_used) END AS memory_used
            FROM gpu_process_samples p
            WHERE s.last_seen >= $1::timestamptz AND p.server_id = s.id AND p.gpu_id = d.id
              AND p.timestamp = latest.detail_time AND p.bucketed = latest.bucketed
              AND (NOT p.bucketed OR p.present_at_end)
              AND p.timestamp >= $3::timestamptz - interval '1 minute' AND p.timestamp <= $3::timestamptz
              AND latest.process_count IS DISTINCT FROM 0
            GROUP BY p.uid
        ) u
        LEFT JOIN LATERAL (
            SELECT name FROM user_accounts
            WHERE server_id = s.id AND uid = u.uid AND valid_from <= latest.sampled_at
            ORDER BY valid_from DESC LIMIT 1
        ) account ON true
    ) occupants ON true
    WHERE d.server_id = s.id
) gpu ON true
ORDER BY s.id
