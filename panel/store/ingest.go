package store

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/netip"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"icps-labhub/protocol"
)

type rowsToCopy struct {
	name, columns string
	rows          [][]any
}

const (
	networkTable = "network_connections"
	deviceTable  = "gpu_device_samples"
	gpuProcTable = "gpu_process_samples"
	cpuHostTable = "cpu_memory_host_samples"
	cpuProcTable = "cpu_memory_process_samples"
	diskTable    = "disk_home_samples"
)

type programKey struct{ name, exe, cmdline string }

func program(p *protocol.Program) programKey {
	return programKey{p.GetName(), p.GetExe(), p.GetCmdline()}
}

func resolvePrograms(ctx context.Context, tx pgx.Tx, b *protocol.Batch) (map[programKey]int64, error) {
	unique := make(map[programKey]struct{})
	for _, row := range b.Network {
		unique[program(row.Program)] = struct{}{}
		unique[program(row.Parent)] = struct{}{}
		unique[program(row.Grandparent)] = struct{}{}
	}
	for _, frame := range b.Gpu {
		for _, row := range frame.Processes {
			unique[program(row.Process.GetProgram())] = struct{}{}
		}
	}
	for _, row := range b.CpuProcesses {
		unique[program(row.Process.GetProgram())] = struct{}{}
	}
	delete(unique, programKey{})
	resolved := make(map[programKey]int64, len(unique))
	if len(unique) == 0 {
		return resolved, nil
	}
	names, paths, arguments := make([]string, 0, len(unique)), make([]string, 0, len(unique)), make([]string, 0, len(unique))
	for key := range unique {
		names = append(names, key.name)
		paths = append(paths, key.exe)
		arguments = append(arguments, key.cmdline)
	}
	const input = "unnest($1::text[],$2::text[],$3::text[]) AS u(name,exe,cmdline)"
	_, err := tx.Exec(ctx, `INSERT INTO executables(name,exe,cmdline)
	    SELECT u.* FROM `+input+` ORDER BY icps_program_key(u.name,u.exe,u.cmdline) ON CONFLICT DO NOTHING`,
		names, paths, arguments)
	if err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT e.id,e.name,e.exe,e.cmdline FROM `+input+`
	    JOIN executables e ON icps_program_key(e.name,e.exe,e.cmdline)=icps_program_key(u.name,u.exe,u.cmdline)
	    AND (e.name,e.exe,e.cmdline)=(u.name,u.exe,u.cmdline)`, names, paths, arguments)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key programKey
		var id int64
		if err := rows.Scan(&id, &key.name, &key.exe, &key.cmdline); err != nil {
			return nil, err
		}
		resolved[key] = id
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(resolved) != len(unique) {
		return nil, errors.New("program identity hash collision or unresolved identity")
	}
	return resolved, nil
}

func (s *Store) updateAccounts(ctx context.Context, tx pgx.Tx, id int64, at, from time.Time, accounts []*protocol.Account) error {
	if len(accounts) == 0 {
		return nil
	}
	byUID := make(map[uint32]string)
	for _, a := range accounts {
		if a.Name != "" {
			byUID[a.Uid] = a.Name
		}
	}
	ids, names := make([]int64, 0, len(byUID)), make([]string, 0, len(byUID))
	for uid, name := range byUID {
		ids = append(ids, int64(uid))
		names = append(names, name)
	}
	hour := startOfHour(at, s.location)
	// Use hour-aligned transitions so an hourly row has one historical identity.
	_, err := tx.Exec(ctx, `INSERT INTO user_accounts(server_id,uid,valid_from,name)
	    SELECT $1,u.uid,CASE WHEN latest.name IS NULL THEN $2::timestamptz ELSE $3::timestamptz END,u.name
	    FROM unnest($4::bigint[],$5::text[]) AS u(uid,name)
	    LEFT JOIN LATERAL (
	        SELECT name FROM user_accounts AS h WHERE h.server_id=$1 AND h.uid=u.uid
	        ORDER BY valid_from DESC LIMIT 1
	    ) latest ON true
	    WHERE latest.name IS DISTINCT FROM u.name
	    ON CONFLICT (server_id,uid,valid_from) DO UPDATE SET name=EXCLUDED.name`,
		id, startOfHour(from, s.location), hour.Add(time.Hour), ids, names)
	return err
}

type batchRows struct {
	programs                          map[programKey]int64
	err                               error
	now                               time.Time
	compact                           bool
	deviceMinutes, gpuUsers, cpuUsers [][]any
}

func (b *batchRows) fail(err error) {
	if b.err == nil {
		b.err = err
	}
}

func (b *batchRows) ts(n int64) time.Time {
	t, err := sampleTime(n, b.now)
	if err != nil {
		b.fail(err)
	}
	return t
}

func (b *batchRows) count(n uint64) int64 {
	v, err := nonnegative(n)
	if err != nil {
		b.fail(err)
	}
	return v
}

func (b *batchRows) optionalCount(n *uint64) any {
	if n == nil {
		return nil
	}
	return b.count(*n)
}

func (b *batchRows) duration(n float64, allowZero bool) float64 {
	if math.IsInf(n, 0) || math.IsNaN(n) || n < 0 || (!allowZero && n == 0) || n > 3600 {
		b.fail(errors.New("invalid observed sample duration"))
	}
	return n
}

func (b *batchRows) utilization(n *uint32) any {
	if n == nil {
		return nil
	}
	if *n > 100 {
		b.fail(errors.New("GPU utilization exceeds 100%"))
	}
	return int16(*n)
}

func (b *batchRows) ip(value string) any {
	if value == "" {
		return nil
	}
	ip, err := netip.ParseAddr(value)
	if err != nil || ip.Zone() != "" {
		b.fail(errors.New("invalid socket address"))
		return nil
	}
	return ip
}

func nullable[T comparable](v T) any {
	var zero T
	if v == zero {
		return nil
	}
	return v
}

func (b *batchRows) process(p *protocol.Process) []any {
	if p == nil || p.Pid <= 0 {
		b.fail(errors.New("invalid process identity"))
		return []any{nil, nil, nil, nil}
	}
	var start any
	if p.StartNs != 0 {
		start = b.ts(p.StartNs)
	}
	return []any{int64(p.Uid), p.Pid, start, nullable(b.programs[program(p.Program)])}
}

func (b *batchRows) networkRows(id int64, samples []*protocol.NetworkSample) rowsToCopy {
	result := rowsToCopy{name: networkTable,
		columns: "server_id timestamp uid pid ppid gppid exe_id pexe_id gpexe_id family protocol laddr raddr lport rport netns domain send_bytes recv_bytes send_ops recv_ops bucketed"}
	for _, n := range samples {
		if n.Family != 0 && n.Family != 2 && n.Family != 10 || n.IpProtocol > 255 || n.Lport > 65535 || n.Rport > 65535 {
			b.fail(errors.New("invalid socket metadata"))
		}
		result.rows = append(result.rows, []any{
			id, b.ts(n.TimeNs), int64(n.Uid), nullable(n.Pid), nullable(n.Ppid), nullable(n.Gppid),
			nullable(b.programs[program(n.Program)]), nullable(b.programs[program(n.Parent)]), nullable(b.programs[program(n.Grandparent)]),
			int16(n.Family), int16(n.IpProtocol), b.ip(n.Laddr), b.ip(n.Raddr), int32(n.Lport), int32(n.Rport), b.count(n.Netns), nullable(n.Domain),
			b.count(n.SendBytes), b.count(n.RecvBytes), b.count(n.SendOps), b.count(n.RecvOps), b.compact,
		})
	}
	return result
}

func (b *batchRows) gpuRows(ctx context.Context, tx pgx.Tx, id int64, frames []*protocol.GPUFrame) (rowsToCopy, rowsToCopy) {
	devices := rowsToCopy{name: deviceTable, columns: "server_id timestamp gpu_id gpu_index observed_seconds memory_used gpu_utilization memory_utilization encoder_utilization decoder_utilization process_count"}
	processes := rowsToCopy{name: gpuProcTable, columns: "server_id timestamp gpu_id uid pid process_start_time exe_id memory_used sm_utilization memory_utilization encoder_utilization decoder_utilization"}
	if b.compact {
		devices.columns += " bucketed sampled_at memory_sampled_at last_memory_used"
		processes.columns += " bucketed present_at_end last_memory_used"
	}
	deviceIDs := make(map[string]int64)
	frameKeys := make(map[struct {
		uuid string
		ns   int64
	}]bool)
	for _, f := range frames {
		key := struct {
			uuid string
			ns   int64
		}{f.Uuid, f.TimeNs / 1000}
		if f.Uuid == "" || f.Index < 0 || frameKeys[key] || b.compact != (f.Minute != nil) {
			b.fail(errors.New("invalid or repeated GPU frame"))
			break
		}
		frameKeys[key] = true
		gpuID, ok := deviceIDs[f.Uuid]
		if !ok {
			err := tx.QueryRow(ctx, `INSERT INTO gpu_devices(server_id,uuid,name,memory_total) VALUES($1,$2,$3,$4)
			    ON CONFLICT(server_id,uuid) DO UPDATE SET name=coalesce(nullif(EXCLUDED.name,''),gpu_devices.name),
			    memory_total=coalesce(EXCLUDED.memory_total,gpu_devices.memory_total) RETURNING id`,
				id, f.Uuid, f.Name, b.optionalCount(f.MemoryTotal)).Scan(&gpuID)
			if err != nil {
				b.fail(err)
				break
			}
			deviceIDs[f.Uuid] = gpuID
		}
		timestamp := b.ts(f.TimeNs)
		device := []any{id, timestamp, gpuID, f.Index, b.duration(f.ObservedSeconds, false), b.optionalCount(f.MemoryUsed),
			b.utilization(f.GpuUtilization), b.utilization(f.MemoryUtilization), b.utilization(f.EncoderUtilization), b.utilization(f.DecoderUtilization), f.ProcessCount}
		if b.compact {
			device = append(device, b.gpuMinute(id, gpuID, timestamp, f)...)
		}
		devices.rows = append(devices.rows, device)
		pids := make(map[int32]bool)
		for _, p := range f.Processes {
			if !b.compact || p.PresentAtEnd {
				if pids[p.Process.GetPid()] {
					b.fail(errors.New("duplicate PID within GPU sample"))
					break
				}
				pids[p.Process.GetPid()] = true
			}
			row := append([]any{id, timestamp, gpuID}, b.process(p.Process)...)
			row = append(row, b.optionalCount(p.MemoryUsed), b.utilization(p.SmUtilization), b.utilization(p.MemoryUtilization),
				b.utilization(p.EncoderUtilization), b.utilization(p.DecoderUtilization))
			if b.compact {
				row = append(row, true, p.PresentAtEnd, b.optionalCount(p.LastMemoryUsed))
			}
			processes.rows = append(processes.rows, row)
		}
		if f.ProcessCount != nil && *f.ProcessCount < int32(len(pids)) {
			b.fail(errors.New("invalid GPU process count"))
		}
	}
	return devices, processes
}

func (b *batchRows) cpuRows(id int64, hosts []*protocol.CPUHost, procs []*protocol.CPUProcess) (rowsToCopy, rowsToCopy) {
	host := rowsToCopy{name: cpuHostTable, columns: "server_id timestamp observed_seconds cpu_count cpu_user cpu_system cpu_nice cpu_idle cpu_iowait cpu_irq cpu_softirq cpu_steal memory_sample_time memory_observed_seconds memory_total memory_available memory_free memory_cached memory_buffers swap_total swap_free cpu_window_end"}
	process := rowsToCopy{name: cpuProcTable, columns: "server_id timestamp uid pid process_start_time exe_id observed_seconds cpu_user cpu_system thread_count_max memory_sample_time memory_observed_seconds memory_pss swap_pss"}
	if b.compact {
		process.columns += " bucketed"
	}
	for _, h := range hosts {
		row := []any{id, b.ts(h.TimeNs), b.duration(h.ObservedSeconds, true), nullable(h.CpuCount)}
		if c := h.Cpu; c != nil {
			row = append(row, b.count(c.User), b.count(c.System), b.count(c.Nice), b.count(c.Idle), b.count(c.Iowait), b.count(c.Irq), b.count(c.Softirq), b.count(c.Steal))
		} else {
			row = append(row, make([]any, 8)...)
		}
		if m := h.Memory; m != nil {
			row = append(row, b.ts(m.TimeNs), b.duration(m.ObservedSeconds, false), b.optionalCount(m.Total), b.optionalCount(m.Available),
				b.optionalCount(m.Free), b.optionalCount(m.Cached), b.optionalCount(m.Buffers), b.optionalCount(m.SwapTotal), b.optionalCount(m.SwapFree))
		} else {
			row = append(row, make([]any, 9)...)
		}
		var windowEnd any
		if h.WindowEndNs != 0 {
			if h.Cpu == nil || h.WindowEndNs <= h.TimeNs {
				b.fail(errors.New("invalid CPU window end"))
			}
			windowEnd = b.ts(h.WindowEndNs)
		}
		host.rows = append(host.rows, append(row, windowEnd))
	}
	for _, p := range procs {
		row := append([]any{id, b.ts(p.TimeNs)}, b.process(p.Process)...)
		row = append(row, b.duration(p.ObservedSeconds, true))
		if p.ObservedSeconds > 0 {
			row = append(row, b.count(p.CpuUser), b.count(p.CpuSystem), int64(p.ThreadCountMax))
		} else {
			row = append(row, nil, nil, nullable(int64(p.ThreadCountMax)))
		}
		if m := p.Memory; m != nil {
			row = append(row, b.ts(m.TimeNs), b.duration(m.ObservedSeconds, false), b.optionalCount(m.Pss), b.optionalCount(m.SwapPss))
		} else {
			row = append(row, make([]any, 4)...)
		}
		if b.compact {
			if p.TimeNs%int64(5*time.Minute) != 0 {
				b.fail(errors.New("unaligned process window"))
			}
			row = append(row, true)
		}
		process.rows = append(process.rows, row)
	}
	return host, process
}

func (b *batchRows) diskRows(id int64, samples []*protocol.DiskSample) rowsToCopy {
	result := rowsToCopy{name: diskTable, columns: "server_id timestamp uid home_path used_bytes"}
	for _, d := range samples {
		if !strings.HasPrefix(d.HomePath, "/") || d.HomePath == "/" {
			b.fail(errors.New("invalid home path"))
		}
		result.rows = append(result.rows, []any{id, b.ts(d.TimeNs), int64(d.Uid), d.HomePath, b.count(d.UsedBytes)})
	}
	return result
}

func (r rowsToCopy) stage(ctx context.Context, tx pgx.Tx) (string, error) {
	if len(r.rows) == 0 {
		return "(SELECT " + strings.Join(cols(r.columns), ",") + " FROM " + r.name + " WHERE false)", nil
	}
	staged := "ingest_" + r.name
	if _, err := tx.Exec(ctx, "CREATE TEMP TABLE "+staged+" (LIKE "+r.name+" INCLUDING DEFAULTS) ON COMMIT DROP"); err != nil {
		return "", err
	}
	columns := cols(r.columns)
	if _, err := tx.CopyFrom(ctx, pgx.Identifier{"pg_temp", staged}, columns, pgx.CopyFromRows(r.rows)); err != nil {
		return "", err
	}
	list := strings.Join(columns, ",")
	_, err := tx.Exec(ctx, "INSERT INTO "+r.name+" ("+list+") SELECT "+list+" FROM pg_temp."+staged)
	return "pg_temp." + staged, err
}

// Inspect partition keys before writes to metadata tables. Partition DDL clones
// their foreign keys and must acquire locks in the same order as maintenance.
func (s *Store) batchDates(batch *protocol.Batch, at, now time.Time) (map[string]map[time.Time]bool, time.Time, error) {
	dates := make(map[string]map[time.Time]bool)
	earliest := at
	var invalid error
	mark := func(table string, ns int64) {
		t, err := sampleTime(ns, now)
		if err != nil {
			invalid = err
			return
		}
		if t.Before(earliest) {
			earliest = t
		}
		if dates[table] == nil {
			dates[table] = make(map[time.Time]bool)
		}
		dates[table][beginningOfDay(t, s.location)] = true
	}
	for _, row := range batch.Network {
		mark(networkTable, row.TimeNs)
	}
	for _, row := range batch.Gpu {
		mark(deviceTable, row.TimeNs)
		if len(row.Processes) > 0 {
			mark(gpuProcTable, row.TimeNs)
		}
	}
	for _, row := range batch.CpuHosts {
		mark(cpuHostTable, row.TimeNs)
	}
	for _, row := range batch.CpuProcesses {
		mark(cpuProcTable, row.TimeNs)
	}
	for _, row := range batch.CpuUsers {
		mark(cpuProcTable, row.TimeNs)
	}
	for _, row := range batch.Disk {
		mark(diskTable, row.TimeNs)
	}
	return dates, earliest, invalid
}

func (s *Store) Report(ctx context.Context, batch *protocol.Batch, now time.Time) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		// Creating a partition acquires locks on its foreign-key targets.
		// Serialize V1 writers with maintenance and registration.
		if _, err := tx.Exec(ctx, partitionWriteLockSQL); err != nil {
			return err
		}
		var id int64
		err := tx.QueryRow(ctx, "SELECT id FROM servers WHERE uuid=$1", batch.GetIdentity().GetUuid()).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUnknownServer
		}
		if err != nil {
			return err
		}
		at, err := sampleTime(batch.SentAtNs, now)
		if err != nil {
			return err
		}
		days, earliest, err := s.batchDates(batch, at, now)
		if err != nil {
			return err
		}
		if err := s.ensurePartitions(ctx, tx, id, now, days); err != nil {
			return err
		}
		programs, err := resolvePrograms(ctx, tx, batch)
		if err != nil {
			return err
		}
		data := batchRows{programs: programs, now: now, compact: batch.ProcessWindows}
		for _, u := range batch.CpuUsers {
			data.cpuMinute(id, u)
		}
		network := data.networkRows(id, batch.Network)
		devices, gpuProcs := data.gpuRows(ctx, tx, id, batch.Gpu)
		host, cpuProcs := data.cpuRows(id, batch.CpuHosts, batch.CpuProcesses)
		disk := data.diskRows(id, batch.Disk)
		if data.err != nil {
			return data.err
		}
		tables := []rowsToCopy{network, devices, gpuProcs, host, cpuProcs, disk}
		if err := s.updateAccounts(ctx, tx, id, at, earliest, batch.Accounts); err != nil {
			return err
		}
		staged := make(map[string]string)
		for _, table := range tables {
			if data.compact && (table.name == deviceTable || table.name == gpuProcTable || table.name == cpuProcTable) {
				if len(table.rows) > 0 {
					if _, err := tx.CopyFrom(ctx, pgx.Identifier{table.name}, cols(table.columns), pgx.CopyFromRows(table.rows)); err != nil {
						return fmt.Errorf("store %s windows: %w", table.name, err)
					}
				}
				continue
			}
			source, err := table.stage(ctx, tx)
			if err != nil {
				return fmt.Errorf("stage %s: %w", table.name, err)
			}
			staged[table.name] = source
		}
		active := []bool{len(network.rows) > 0, len(devices.rows) > 0, len(gpuProcs.rows) > 0, len(host.rows) > 0, len(cpuProcs.rows) > 0, len(disk.rows) > 0}
		for i, a := range aggregates {
			if data.compact && a.minuteTable != "" {
				continue
			}
			if active[i] {
				if err := a.update(ctx, tx, staged, s.config.Timezone); err != nil {
					return err
				}
			}
		}
		if err := data.writeMinutes(ctx, tx, s.location); err != nil {
			return err
		}
		if err := storeFilesystems(ctx, tx, id, batch.Filesystems, now); err != nil {
			return err
		}
		if err := storeAgentAlerts(ctx, tx, id, batch.Alerts, now); err != nil {
			return fmt.Errorf("store Agent alerts: %w", err)
		}
		_, err = tx.Exec(ctx, "UPDATE servers SET last_seen=$2, display_name=$3 WHERE id=$1", id, now, batch.Identity.DisplayName)
		return err
	})
}
