package store

const trendStart = `CASE WHEN grain.granularity = '6h'
	THEN date_bin('6 hours', x.hour AT TIME ZONE $1, timestamp '2000-01-01') AT TIME ZONE $1
	ELSE date_trunc(grain.granularity, x.hour, $1) END`

func trendGrain(p *parameters, q Selection, joined, filter string) string {
	if q.All {
		return `, span AS (
			SELECT extract(epoch FROM (max(x.hour)-min(x.hour)))+3600 AS seconds
			FROM ` + joined + ` WHERE ` + filter +
			`), grain AS (SELECT ` + trendGrainCase + ` AS granularity FROM span)`
	}
	return `, grain AS (SELECT ` + trendGrainCase + ` AS granularity FROM (SELECT ` +
		p.add(q.End.Sub(q.Start).Seconds(), "double precision") + ` AS seconds) span)`
}

const trendGrainCase = `CASE
	WHEN seconds <= 2*86400 THEN 'hour'
	WHEN seconds <= 10*86400 THEN '6h'
	WHEN seconds <= 120*86400 THEN 'day'
	WHEN seconds <= 730*86400 THEN 'week'
	WHEN seconds <= 3650*86400 THEN 'month'
	ELSE 'year' END`

const trendEnd = `CASE bucket.granularity
	WHEN 'hour' THEN bucket.bucket_start + interval '1 hour'
	WHEN '6h' THEN ((bucket.bucket_start AT TIME ZONE $1) + interval '6 hours') AT TIME ZONE $1
	ELSE ((bucket.bucket_start AT TIME ZONE $1) + ('1 ' || bucket.granularity)::interval) AT TIME ZONE $1
	END`

func trendPage(query, kind string) string {
	var statistics string
	switch kind {
	case "gpu_users":
		statistics = `sum(combined_card_hours) AS combined_card_hours,
			sum(occupied_card_hours) AS occupied_card_hours, sum(memory_card_hours) AS memory_card_hours,
			sum(core_card_hours) AS core_card_hours, sum(bandwidth_card_hours) AS bandwidth_card_hours`
	case "memory_hosts":
		// Average each host over its valid observations before summing across hosts.
		statistics = `sum(observed_seconds) AS observed_seconds,
			sum(average_total_bytes) AS average_total_bytes, sum(average_used_bytes) AS average_used_bytes,
			sum(average_swap_total_bytes) AS average_swap_total_bytes, sum(average_swap_used_bytes) AS average_swap_used_bytes,
			max(peak_used_bytes::numeric)::text AS peak_used_bytes, max(peak_swap_used_bytes::numeric)::text AS peak_swap_used_bytes`
	case "disk_history":
		// Weight samples within each directory, then sum the directories.
		statistics = `sum(average_bytes::numeric)::text AS average_bytes, sum(min_bytes::numeric)::text AS min_bytes,
			sum(max_bytes::numeric)::text AS max_bytes, sum(sample_count) AS sample_count`
	}
	if statistics != "" {
		query = "SELECT bucket_start, granularity, " + statistics + " FROM (" + query + ") stats GROUP BY 1,2"
	}
	return "SELECT bucket.*, " + trendEnd + " AS bucket_end FROM (" + query + ") bucket ORDER BY bucket_start"
}
