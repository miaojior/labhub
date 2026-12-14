import type { OverviewFilesystem, OverviewServer } from '../api/types';
import { parseBigIntStrict } from './bigint';

export type ServerDiskSummaryStatus =
  | 'available'
  | 'partial'
  | 'all_unavailable'
  | 'empty_snapshot'
  | 'no_snapshot';

export interface EvaluatedFilesystemEntry {
  fs: OverviewFilesystem;
  usedBytes: bigint | null;
  totalBytes: bigint | null;
  availableBytes: bigint | null;
  capacityValid: boolean;
  dedupKey: string | null;
  isDuplicateInSummary: boolean;
}

export interface ServerDiskSummary {
  status: ServerDiskSummaryStatus;
  usedBytes: bigint | null;
  totalBytes: bigint | null;
  usedPercent: number | null;
  sampledAt: string | null;
  totalMounts: number;
  validMounts: number;
  countedMounts: number;
  deduplicatedMounts: number;
  unavailableMounts: number;
  hasPartialUnavailable: boolean;
  entries: EvaluatedFilesystemEntry[];
}

const PERCENT_SCALE = 10_000n;

/**
 * Returns true when a filesystem source explicitly identifies a backing device/export.
 * Empty, whitespace-only, "none" (case-insensitive), or "-" sources are treated as
 * non-explicit and counted per mountpoint instead of deduplicating by source.
 */
export function hasExplicitFilesystemSource(source: string | null | undefined): boolean {
  if (!source) return false;
  const trimmed = source.trim();
  if (trimmed.length === 0) return false;
  if (trimmed === '-') return false;
  if (trimmed.toLowerCase() === 'none') return false;
  return true;
}

/**
 * Computes (usedBytes / totalBytes) * 100 using exact BigInt arithmetic scaled to 4 decimal
 * places (0.0001% precision, round half up) so arbitrarily large volumes (> MAX_SAFE_INTEGER)
 * never lose precision before formatting with formatPercent().
 */
export function computeBigIntPercent(usedBytes: bigint, totalBytes: bigint): number | null {
  if (totalBytes <= 0n || usedBytes < 0n || usedBytes > totalBytes) {
    return null;
  }
  const scaled = (usedBytes * 100n * PERCENT_SCALE * 2n + totalBytes) / (totalBytes * 2n);
  return Number(scaled) / Number(PERCENT_SCALE);
}

function resolveSnapshotSampledAt(
  filesystemsSampledAt: string | null | undefined,
  filesystems: OverviewFilesystem[],
): string | null {
  if (filesystemsSampledAt) {
    return filesystemsSampledAt;
  }
  let latestIso: string | null = null;
  let latestMs = -Infinity;
  for (const fs of filesystems) {
    if (!fs.sampled_at) continue;
    const ms = Date.parse(fs.sampled_at);
    if (Number.isFinite(ms)) {
      if (ms > latestMs) {
        latestMs = ms;
        latestIso = fs.sampled_at;
      }
    } else if (!latestIso) {
      latestIso = fs.sampled_at;
    }
  }
  return latestIso;
}

/**
 * Computes per-server capacity-weighted disk usage:
 *   usedPercent = (sum(used_bytes) / sum(total_bytes)) * 100%
 *
 * Rules:
 * - Uses BigInt accumulation for exact integer byte sums.
 * - Zero used_bytes with positive total_bytes is valid (0.0%).
 * - Skips entries with missing/invalid capacity (null, non-integer, total <= 0, or used > total).
 * - On the same server, mounts with identical (filesystem_type, source, total_bytes, used_bytes)
 *   are counted once when source is explicit. When source is empty, "none", or "-", entries are
 *   keyed by mountpoint.
 * - Different servers are always summarized independently.
 * - Valid network filesystems included by the API are counted as part of effective capacity.
 */
export function summarizeServerDisk(
  server: Pick<OverviewServer, 'filesystems_sampled_at' | 'filesystems'>,
): ServerDiskSummary {
  const filesystems = Array.isArray(server.filesystems) ? server.filesystems : [];
  const sampledAt = resolveSnapshotSampledAt(server.filesystems_sampled_at, filesystems);

  if (filesystems.length === 0) {
    return {
      status: sampledAt ? 'empty_snapshot' : 'no_snapshot',
      usedBytes: null,
      totalBytes: null,
      usedPercent: null,
      sampledAt,
      totalMounts: 0,
      validMounts: 0,
      countedMounts: 0,
      deduplicatedMounts: 0,
      unavailableMounts: 0,
      hasPartialUnavailable: false,
      entries: [],
    };
  }

  const seenKeys = new Set<string>();
  const entries: EvaluatedFilesystemEntry[] = [];

  let usedSum = 0n;
  let totalSum = 0n;
  let validMounts = 0;
  let countedMounts = 0;
  let deduplicatedMounts = 0;
  let unavailableMounts = 0;

  for (const fs of filesystems) {
    const usedBytes = parseBigIntStrict(fs.used_bytes);
    const totalBytes = parseBigIntStrict(fs.total_bytes);
    const availableBytes = parseBigIntStrict(fs.available_bytes);
    const capacityValid =
      usedBytes !== null && totalBytes !== null && totalBytes > 0n && usedBytes <= totalBytes;

    if (!capacityValid) {
      unavailableMounts += 1;
      entries.push({
        fs,
        usedBytes,
        totalBytes,
        availableBytes,
        capacityValid: false,
        dedupKey: null,
        isDuplicateInSummary: false,
      });
      continue;
    }

    validMounts += 1;
    const fsType = (fs.filesystem_type ?? '').trim();
    const trimmedSource = (fs.source ?? '').trim();
    const dedupKey = hasExplicitFilesystemSource(trimmedSource)
      ? JSON.stringify(['src', fsType, trimmedSource, totalBytes.toString(), usedBytes.toString()])
      : JSON.stringify(['mnt', fs.mountpoint]);

    const isDuplicateInSummary = seenKeys.has(dedupKey);
    if (isDuplicateInSummary) {
      deduplicatedMounts += 1;
    } else {
      seenKeys.add(dedupKey);
      usedSum += usedBytes;
      totalSum += totalBytes;
      countedMounts += 1;
    }

    entries.push({
      fs,
      usedBytes,
      totalBytes,
      availableBytes,
      capacityValid: true,
      dedupKey,
      isDuplicateInSummary,
    });
  }

  if (countedMounts === 0 || totalSum <= 0n) {
    return {
      status: 'all_unavailable',
      usedBytes: null,
      totalBytes: null,
      usedPercent: null,
      sampledAt,
      totalMounts: filesystems.length,
      validMounts,
      countedMounts: 0,
      deduplicatedMounts,
      unavailableMounts,
      hasPartialUnavailable: false,
      entries,
    };
  }

  const usedPercent = computeBigIntPercent(usedSum, totalSum);
  const hasPartialUnavailable = unavailableMounts > 0;

  return {
    status: hasPartialUnavailable ? 'partial' : 'available',
    usedBytes: usedSum,
    totalBytes: totalSum,
    usedPercent,
    sampledAt,
    totalMounts: filesystems.length,
    validMounts,
    countedMounts,
    deduplicatedMounts,
    unavailableMounts,
    hasPartialUnavailable,
    entries,
  };
}
