import { describe, expect, it } from 'vitest';
import {
  compareBigIntStrings,
  formatBytesBigInt,
  formatExactBytes,
  formatNsAsCoreHours,
  nsToCoreHours,
  formatPercent,
  parseBigIntStrict,
  sumBigInts,
} from '../utils/bigint';
import {
  computeBigIntPercent,
  hasExplicitFilesystemSource,
  summarizeServerDisk,
} from '../utils/diskSummary';
import { formatUserIdentity } from '../utils/identity';
import {
  parseSharedFiltersFromSearch,
  toApiTimeParams,
  toApiUserParams,
  writeSharedFiltersToSearch,
} from '../utils/queryState';
import {
  alignRangeToWholeHours,
  computePresetBeijingRange,
  parseBeijingInputToRFC3339,
  validateCustomTimeRange,
} from '../utils/time';
import { buildTrendTimeline, trendLabels, trendPointRange } from '../utils/trend';
import type { OverviewFilesystem, ServerRow, TrendBucket } from '../api/types';

describe('BigInt byte & CPU nanosecond precision', () => {
  it('sums and compares integers exceeding Number.MAX_SAFE_INTEGER without precision loss', () => {
    const a = '9007199254740993'; // 2^53 + 1
    const b = '9007199254740995'; // 2^53 + 3
    const sum = sumBigInts([parseBigIntStrict(a)!, parseBigIntStrict(b)!]);
    expect(sum.toString()).toBe('18014398509481988');
    expect(formatExactBytes(sum)).toBe('18,014,398,509,481,988 B');
    expect(compareBigIntStrings(a, b)).toBe(-1);
    expect(compareBigIntStrings(b, a)).toBe(1);
    expect(formatBytesBigInt('1073741824')).toBe('1.00 GiB');
    expect(formatBytesBigInt('0')).toBe('0 B');
    expect(formatBytesBigInt(null)).toBe('—');
  });

  it('converts CPU nanoseconds to exact Core·h (1 core 50% for 1h = 0.5 Core·h)', () => {
    const halfCoreHourNs = '1800000000000';
    expect(nsToCoreHours(halfCoreHourNs)).toBeCloseTo(0.5, 6);
    expect(formatNsAsCoreHours(halfCoreHourNs, 3)).toBe('0.500 Core·h');
  });
});

describe('Beijing time (Asia/Shanghai) natural days and custom editing', () => {
  it('computes today, 7d, 30d and 90d ranges ending at tomorrow 00:00:00+08:00 (exclusive)', () => {
    // 2026-12-02 14:35:20+08:00
    const nowMs = Date.parse('2026-12-02T14:35:20+08:00');
    const r7 = computePresetBeijingRange('7d', nowMs);
    expect(r7.start).toBe('2026-11-26T00:00:00+08:00');
    expect(r7.end).toBe('2026-12-03T00:00:00+08:00');

    const r30 = computePresetBeijingRange('30d', nowMs);
    expect(r30.start).toBe('2026-11-03T00:00:00+08:00');
    expect(r30.end).toBe('2026-12-03T00:00:00+08:00');

    for (const [preset, start] of [
      ['today', '2026-12-02T00:00:00+08:00'],
      ['90d', '2026-09-04T00:00:00+08:00'],
    ] as const) {
      const filters = parseSharedFiltersFromSearch(new URLSearchParams({ preset }));
      expect(toApiTimeParams(filters)).toEqual({ preset });
      expect(computePresetBeijingRange(filters.preset, nowMs)).toEqual({
        start,
        end: '2026-12-03T00:00:00+08:00',
      });
    }
  });

  it('parses directly edited Beijing inputs and rejects invalid calendar dates or reversed bounds', () => {
    expect(parseBeijingInputToRFC3339('2026-12-01 08:30')).toBe('2026-12-01T08:30:00+08:00');
    expect(parseBeijingInputToRFC3339('2026-02-30 10:00')).toBeNull();

    const start = parseBeijingInputToRFC3339('2026-12-02 10:00');
    const end = parseBeijingInputToRFC3339('2026-12-02 09:00');
    expect(validateCustomTimeRange(start, end).valid).toBe(false);

    const aligned = alignRangeToWholeHours(
      '2026-12-02T08:35:00+08:00',
      '2026-12-02T13:20:00+08:00',
    );
    expect(aligned).toEqual({
      start: '2026-12-02T08:00:00+08:00',
      end: '2026-12-02T14:00:00+08:00',
    });
  });

  it('materializes missing hours in timeline so charts expose real gaps', () => {
    const timeline = buildTrendTimeline([
      '2026-12-02T08:00:00+08:00',
      '2026-12-02T10:00:00+08:00',
    ], [{ granularity: 'hour' }]);
    expect(timeline).toEqual([
      '2026-12-02T08:00:00+08:00',
      '2026-12-02T09:00:00+08:00',
      '2026-12-02T10:00:00+08:00',
    ]);
  });

  it('preserves missing calendar months and zooms within the original query bounds', () => {
    const january = '2026-01-01T00:00:00+08:00';
    const march = '2026-03-01T00:00:00+08:00';
    const rows: TrendBucket[] = [
      { granularity: 'month', bucket_start: january, bucket_end: '2026-02-01T00:00:00+08:00' },
      { granularity: 'month', bucket_start: march, bucket_end: '2026-04-01T00:00:00+08:00' },
    ];
    const timeline = buildTrendTimeline([january, march], rows);
    expect(trendLabels(timeline, rows)).toEqual(['2026-01', '2026-02', '2026-03']);
    const filters = parseSharedFiltersFromSearch(new URLSearchParams({
      start: '2026-01-12T10:45:00+08:00',
      end: '2026-03-22T00:00:00+08:00',
    }));
    expect(trendPointRange(rows, timeline[0], filters)).toEqual({
      timeMode: 'custom',
      start: '2026-01-12T10:45:00+08:00',
      end: '2026-02-01T00:00:00+08:00',
    });
    expect(trendPointRange(rows, timeline[1], filters)).toBeNull();
  });
});

describe('URL state & OpenAPI query parameters', () => {
  it('defaults to 7d, public scope, default user mode', () => {
    const state = parseSharedFiltersFromSearch(new URLSearchParams());
    expect(state.preset).toBe('7d');
    expect(state.scope).toBe('public');
    expect(state.userMode).toBe('default');
    expect(toApiTimeParams(state)).toEqual({ preset: '7d' });
    expect(toApiUserParams(state)).toEqual({ user_mode: 'default' });
  });

  it('submits user_mode=selected without uid when user selection is cleared (never falls back to all)', () => {
    const cleared = parseSharedFiltersFromSearch(new URLSearchParams('user_mode=selected'));
    expect(cleared.userMode).toBe('selected');
    expect(cleared.uids).toEqual([]);
    expect(toApiUserParams(cleared)).toEqual({ user_mode: 'selected' });

    const serialized = writeSharedFiltersToSearch(cleared);
    expect(serialized.get('user_mode')).toBe('selected');
    expect(serialized.getAll('uid')).toEqual([]);
  });

  it('submits exact username independently of user_mode and uid, and custom time without preset', () => {
    const state = parseSharedFiltersFromSearch(
      new URLSearchParams(
        'server=1&server=2&username=alice&start=2026-12-01T00:00:00%2B08:00&end=2026-12-02T00:00:00%2B08:00&scope=reserved',
      ),
    );
    expect(state.servers).toEqual(['1', '2']);
    expect(toApiUserParams(state)).toEqual({ username: 'alice' });
    expect(toApiTimeParams(state)).toEqual({
      start: '2026-12-01T00:00:00+08:00',
      end: '2026-12-02T00:00:00+08:00',
    });
    expect(state.scope).toBe('reserved');
  });
});

describe('Cross-server user identity formatting', () => {
  it('formats merged username, per-server username+UID, and unresolved UID with server name', () => {
    const serverMap = new Map<string, ServerRow>([
      [
        '1',
        {
          id: '1',
          uuid: '00000000-0000-0000-0000-000000000001',
          display_name: 'compute-a',
          last_seen: '2026-12-02T10:00:00+08:00',
          online: true,
        },
      ],
    ]);

    expect(formatUserIdentity({ username: 'alice', uid: 1001, server_id: '1' }, serverMap)).toBe(
      'alice (UID 1001)',
    );
    expect(formatUserIdentity({ username: 'alice', uid: null, server_id: null }, serverMap)).toBe(
      'alice',
    );
    expect(formatUserIdentity({ username: null, uid: 2048, server_id: '1' }, serverMap)).toBe(
      'UID 2048 @ compute-a',
    );
  });
});

function makeFs(overrides: Partial<OverviewFilesystem>): OverviewFilesystem {
  return {
    mountpoint: '/',
    source: '/dev/nvme0n1p2',
    filesystem_type: 'ext4',
    sampled_at: '2026-12-02T08:01:00+08:00',
    used_bytes: '100',
    total_bytes: '1000',
    available_bytes: '900',
    used_percent: 10,
    ...overrides,
  };
}

describe('Per-server BigInt capacity-weighted disk summary', () => {
  it('weights combined occupancy by volume capacity using BigInt (not arithmetic average)', () => {
    // 100 GiB @ 80% + 900 GiB @ 10% => 170 / 1000 = 17.0% (arithmetic mean would be 45.0%)
    const summary = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/',
          source: '/dev/nvme0n1p2',
          used_bytes: '85899345920', // 80 GiB
          total_bytes: '107374182400', // 100 GiB
          available_bytes: '21474836480',
          used_percent: 80,
        }),
        makeFs({
          mountpoint: '/data',
          source: '/dev/sda1',
          filesystem_type: 'xfs',
          used_bytes: '96636764160', // 90 GiB
          total_bytes: '966367641600', // 900 GiB
          available_bytes: '869730877440',
          used_percent: 10,
        }),
      ],
    });

    expect(summary.status).toBe('available');
    expect(summary.hasPartialUnavailable).toBe(false);
    expect(summary.usedBytes).toBe(182536110080n);
    expect(summary.totalBytes).toBe(1073741824000n);
    expect(formatPercent(summary.usedPercent)).toBe('17.0%');

    // Beyond Number.MAX_SAFE_INTEGER precision check
    const huge = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/huge1',
          source: '/dev/sdb1',
          used_bytes: '9007199254740993', // 2^53 + 1
          total_bytes: '18014398509481986', // 2 * (2^53 + 1) => 50%
          used_percent: 50,
        }),
        makeFs({
          mountpoint: '/huge2',
          source: '/dev/sdc1',
          used_bytes: '0',
          total_bytes: '18014398509481986', // 0%
          used_percent: 0,
        }),
      ],
    });
    expect(huge.usedBytes).toBe(9007199254740993n);
    expect(huge.totalBytes).toBe(36028797018963972n);
    expect(formatPercent(huge.usedPercent)).toBe('25.0%');
    expect(computeBigIntPercent(9007199254740993n, 9007199254740993n)).toBe(100);
  });

  it('deduplicates mounts with identical type, explicit source, total, and used on the same server while preserving all entries', () => {
    const summary = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/',
          source: '/dev/nvme0n1p2',
          filesystem_type: 'ext4',
          used_bytes: '400',
          total_bytes: '1000',
          used_percent: 40,
        }),
        makeFs({
          mountpoint: '/var/lib/docker',
          source: '/dev/nvme0n1p2',
          filesystem_type: 'ext4',
          used_bytes: '400',
          total_bytes: '1000',
          used_percent: 40,
        }),
        makeFs({
          mountpoint: '/data',
          source: '/dev/sda1',
          filesystem_type: 'xfs',
          used_bytes: '100',
          total_bytes: '1000',
          used_percent: 10,
        }),
        // Same source as '/', but different used_bytes -> counted separately
        makeFs({
          mountpoint: '/subvol',
          source: '/dev/nvme0n1p2',
          filesystem_type: 'ext4',
          used_bytes: '500',
          total_bytes: '1000',
          used_percent: 50,
        }),
      ],
    });

    // Counted: (400 + 100 + 500) / (1000 + 1000 + 1000) = 1000 / 3000 = 33.3%
    expect(summary.totalMounts).toBe(4);
    expect(summary.countedMounts).toBe(3);
    expect(summary.deduplicatedMounts).toBe(1);
    expect(summary.entries).toHaveLength(4);
    expect(summary.entries[0].isDuplicateInSummary).toBe(false);
    expect(summary.entries[1].isDuplicateInSummary).toBe(true);
    expect(formatPercent(summary.usedPercent)).toBe('33.3%');
  });

  it('counts empty, none, and - sources by mountpoint and includes network filesystems independently per server', () => {
    expect(hasExplicitFilesystemSource(null)).toBe(false);
    expect(hasExplicitFilesystemSource('')).toBe(false);
    expect(hasExplicitFilesystemSource('   ')).toBe(false);
    expect(hasExplicitFilesystemSource('none')).toBe(false);
    expect(hasExplicitFilesystemSource('NONE')).toBe(false);
    expect(hasExplicitFilesystemSource('-')).toBe(false);
    expect(hasExplicitFilesystemSource('/dev/sda1')).toBe(true);
    expect(hasExplicitFilesystemSource('10.0.0.1:/share')).toBe(true);

    const summary = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/mnt/a',
          source: null,
          filesystem_type: 'fuse',
          used_bytes: '800',
          total_bytes: '1000',
        }),
        makeFs({
          mountpoint: '/mnt/b',
          source: '',
          filesystem_type: 'fuse',
          used_bytes: '800',
          total_bytes: '1000',
        }),
        makeFs({
          mountpoint: '/mnt/c',
          source: 'none',
          filesystem_type: 'fuse',
          used_bytes: '800',
          total_bytes: '1000',
        }),
        makeFs({
          mountpoint: '/mnt/d',
          source: '-',
          filesystem_type: 'fuse',
          used_bytes: '800',
          total_bytes: '1000',
        }),
        makeFs({
          mountpoint: '/mnt/nfs',
          source: '10.0.0.1:/export',
          filesystem_type: 'nfs4',
          used_bytes: '0',
          total_bytes: '1000',
        }),
      ],
    });

    // All 5 counted: 3200 / 5000 = 64.0%
    expect(summary.countedMounts).toBe(5);
    expect(summary.deduplicatedMounts).toBe(0);
    expect(formatPercent(summary.usedPercent)).toBe('64.0%');

    // Different servers with identical NFS export are summarized independently
    const serverB = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/mnt/nfs',
          source: '10.0.0.1:/export',
          filesystem_type: 'nfs4',
          used_bytes: '600',
          total_bytes: '1000',
        }),
      ],
    });
    expect(formatPercent(serverB.usedPercent)).toBe('60.0%');
  });

  it('treats valid zero used_bytes as 0.0%, skips missing/invalid entries with partial flag, and distinguishes empty/no/all-unavailable states', () => {
    const validZero = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/empty-disk',
          source: '/dev/sdb1',
          used_bytes: '0',
          total_bytes: '500000000000',
          available_bytes: '500000000000',
          used_percent: 0,
        }),
      ],
    });
    expect(validZero.status).toBe('available');
    expect(validZero.usedPercent).toBe(0);
    expect(formatPercent(validZero.usedPercent)).toBe('0.0%');

    const partial = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/',
          used_bytes: '250',
          total_bytes: '1000',
        }),
        makeFs({
          mountpoint: '/mnt/missing',
          source: null,
          used_bytes: null,
          total_bytes: null,
          available_bytes: null,
          used_percent: null,
        }),
        makeFs({
          mountpoint: '/mnt/zero-total',
          source: '/dev/loop0',
          used_bytes: '0',
          total_bytes: '0',
          used_percent: 0,
        }),
        makeFs({
          mountpoint: '/mnt/overflow',
          source: '/dev/sdd1',
          used_bytes: '1500',
          total_bytes: '1000',
          used_percent: 150,
        }),
      ],
    });
    expect(partial.status).toBe('partial');
    expect(partial.hasPartialUnavailable).toBe(true);
    expect(partial.validMounts).toBe(1);
    expect(partial.unavailableMounts).toBe(3);
    expect(formatPercent(partial.usedPercent)).toBe('25.0%');

    const allUnavailable = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        makeFs({
          mountpoint: '/mnt/nfs',
          used_bytes: null,
          total_bytes: null,
          available_bytes: null,
          used_percent: null,
        }),
        makeFs({
          mountpoint: '/mnt/bad',
          used_bytes: '100',
          total_bytes: '0',
          used_percent: null,
        }),
      ],
    });
    expect(allUnavailable.status).toBe('all_unavailable');
    expect(allUnavailable.usedPercent).toBeNull();
    expect(allUnavailable.hasPartialUnavailable).toBe(false);

    const emptySnapshot = summarizeServerDisk({
      filesystems_sampled_at: '2026-12-01T17:59:00+08:00',
      filesystems: [],
    });
    expect(emptySnapshot.status).toBe('empty_snapshot');
    expect(emptySnapshot.usedPercent).toBeNull();
    expect(emptySnapshot.sampledAt).toBe('2026-12-01T17:59:00+08:00');

    const noSnapshot = summarizeServerDisk({
      filesystems_sampled_at: null,
      filesystems: [],
    });
    expect(noSnapshot.status).toBe('no_snapshot');
    expect(noSnapshot.usedPercent).toBeNull();
    expect(noSnapshot.sampledAt).toBeNull();
  });
});
