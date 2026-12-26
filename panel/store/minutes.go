package store

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"icps-labhub/protocol"
)

// Optional measurements contribute neither a numerator nor a denominator.
func (b *batchRows) integral(value, seconds float64) (any, any) {
	if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || (seconds == 0 && value != 0) {
		b.fail(errors.New("invalid metric integral"))
	}
	if seconds == 0 {
		return nil, nil
	}
	return value, b.duration(seconds, false)
}

func (b *batchRows) cpuMinute(id int64, u *protocol.CPUUserMinute) {
	at := b.ts(u.TimeNs)
	if !b.compact || at != at.Truncate(time.Minute) || (u.CpuUser == nil) != (u.CpuSystem == nil) {
		b.fail(errors.New("invalid CPU minute"))
		return
	}
	m := u.GetMemory()
	if m == nil {
		m = &protocol.ProcessMemory{}
	}
	var pss, swap, pssTime, swapTime any
	if u.Memory != nil {
		if b.ts(m.TimeNs).Truncate(time.Minute) != at {
			b.fail(errors.New("PSS sample outside CPU minute"))
		}
		seconds := b.duration(m.ObservedSeconds, false)
		if m.Pss != nil {
			pss, pssTime = float64(*m.Pss)*seconds, seconds
		}
		if m.SwapPss != nil {
			swap, swapTime = float64(*m.SwapPss)*seconds, seconds
		}
	}
	b.cpuUsers = append(b.cpuUsers, []any{id, at, int64(u.Uid), b.optionalCount(u.CpuUser), b.optionalCount(u.CpuSystem),
		pssTime, pss, swapTime, swap, b.optionalCount(m.Pss), b.optionalCount(m.SwapPss)})
}

func (b *batchRows) gpuMinute(id, gpuID int64, at time.Time, f *protocol.GPUFrame) []any {
	m := f.Minute
	last := b.ts(m.SampledAtNs)
	if last.Truncate(time.Minute) != at || m.OccupiedSeconds+m.IdleSeconds > f.ObservedSeconds+1e-6 {
		b.fail(errors.New("invalid GPU minute"))
	}
	var memoryAt any
	if m.LastMemoryUsed != nil {
		t := b.ts(m.MemorySampledAtNs)
		if t.Truncate(time.Minute) != at || t.After(last) {
			b.fail(errors.New("invalid GPU memory sample time"))
		}
		memoryAt = t
	}
	occupied := b.duration(m.OccupiedSeconds, true)
	idle := b.duration(m.IdleSeconds, true)
	var occupiedTime, idleTime, knownTime any
	if occupied+idle > 0 {
		occupiedTime, idleTime, knownTime = occupied, idle, occupied+idle
	}
	row := []any{id, at, gpuID, f.ObservedSeconds, occupiedTime, idleTime, knownTime}
	for _, metric := range []*protocol.WeightedMetric{m.Core, m.Bandwidth, m.Memory, m.Encoder, m.Decoder} {
		value, seconds := b.integral(metric.GetIntegral(), metric.GetSeconds())
		if metric.GetSeconds() > f.ObservedSeconds+1e-6 || (metric != m.Memory && metric.GetIntegral() > 100*metric.GetSeconds()+1e-6) {
			b.fail(errors.New("invalid GPU measurement"))
		}
		row = append(row, value, seconds)
	}
	b.deviceMinutes = append(b.deviceMinutes, append(row, b.optionalCount(m.MemoryMax)))
	for _, u := range m.Users {
		core, coreTime := b.integral(u.CoreEquivalentSeconds, u.CoreObservedSeconds)
		bandwidth, bandwidthTime := b.integral(u.BandwidthEquivalentSeconds, u.BandwidthObservedSeconds)
		seconds := b.duration(u.OccupiedSeconds, false)
		memory, _ := b.integral(u.MemoryIntegral, seconds)
		if seconds > occupied+1e-6 || u.MemoryEquivalentSeconds > seconds+1e-6 ||
			u.CoreEquivalentSeconds > u.CoreObservedSeconds+1e-6 || u.BandwidthEquivalentSeconds > u.BandwidthObservedSeconds+1e-6 {
			b.fail(errors.New("invalid GPU user allocation"))
		}
		b.gpuUsers = append(b.gpuUsers, []any{id, at, gpuID, int64(u.Uid), seconds, b.duration(u.MemoryEquivalentSeconds, true),
			core, bandwidth, coreTime, bandwidthTime, memory, u.EncoderIntegral, u.DecoderIntegral, b.count(u.MemoryMax)})
	}
	return []any{true, last, memoryAt, b.optionalCount(m.LastMemoryUsed)}
}

// Pipeline both granularities in one round trip. Use only the incoming delta
// for the hour, never the cumulative values of a previously updated minute.
func queueMinutes(batch *pgx.Batch, a aggregate, rows [][]any, loc *time.Location) {
	if len(rows) == 0 {
		return
	}
	args := make([]string, len(a.columns()))
	for i := range args {
		args[i] = "$" + strconv.Itoa(i+1)
	}
	values := "VALUES (" + strings.Join(args, ",") + ")"
	hourly := a.upsert(values)
	a.keys = strings.Replace(a.keys, " hour", " minute", 1)
	a.table = a.minuteTable
	minute := a.upsert(values)
	for _, row := range rows {
		batch.Queue(minute, row...)
		hour := append([]any(nil), row...)
		hour[1] = startOfHour(row[1].(time.Time), loc)
		batch.Queue(hourly, hour...)
	}
}

func (b *batchRows) writeMinutes(ctx context.Context, tx pgx.Tx, loc *time.Location) error {
	var batch pgx.Batch
	queueMinutes(&batch, cpuUserRollup, b.cpuUsers, loc)
	queueMinutes(&batch, gpuDeviceRollup, b.deviceMinutes, loc)
	queueMinutes(&batch, gpuUserRollup, b.gpuUsers, loc)
	if batch.Len() == 0 {
		return nil
	}
	if err := tx.SendBatch(ctx, &batch).Close(); err != nil {
		return fmt.Errorf("write resource summaries: %w", err)
	}
	return nil
}
