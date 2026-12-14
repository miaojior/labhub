import { useCallback, useEffect, useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import { apiClient, isAbortError } from '../api/client';
import type {
  CPUHostRow,
  CPUUserRow,
  CoverageSegment,
  MemoryHostRow,
  MemoryUserRow,
  ServerRow,
  TimeQueryParams,
  UserFilterQueryParams,
} from '../api/types';
import { DEFAULT_LOCALE, type Locale, translate } from '../i18n';
import {
  nsToCoreHours,
  parseBigIntOrZero,
  parseBigIntStrict,
} from '../utils/bigint';
import { formatUserIdentity } from '../utils/identity';
import {
  buildTrendTimeline,
  trendKey,
  trendLabels,
} from '../utils/trend';

const BYTES_PER_GIB = 1024 ** 3;
const DEFAULT_USER_PAGE_LIMIT = 200;

export interface ComputeQueryParams {
  servers?: string[];
  time: TimeQueryParams;
  users: UserFilterQueryParams;
  hostKey: string;
  userKey: string;
}

export interface CpuHostSummary {
  util: number | null;
  idle: number | null;
  iowait: number | null;
  hostCount: number;
  totalObservedSeconds: number;
}

export interface CpuUserSummary {
  totalUserNs: bigint;
  totalSysNs: bigint;
  totalCoreHours: number | null;
  rowCount: number;
}

export interface MemoryHostSummary {
  totalAvgUsed: number | null;
  totalAvgCap: number | null;
  avgUsedPercent: number | null;
  totalAvgSwapUsed: number | null;
  maxHostPeak: bigint | null;
  hostCount: number;
}

export interface MemoryUserSummary {
  userGibHours: number | null;
  userSwapGibHours: number | null;
  maxUserPeakPss: bigint | null;
  hasAnySwap: boolean;
  rowCount: number;
}

export interface CPUUserTableRow extends CPUUserRow {
  _key: string;
}

export interface MemoryUserTableRow extends MemoryUserRow {
  _key: string;
}

export interface IndependentPaginationState {
  offset: number;
  limit: number;
  nextOffset?: number;
  isPartialPage: boolean;
  setLimit: (limit: number) => void;
  resetFirst: () => void;
  goPrev: () => void;
  goNext: () => void;
}

interface OffsetCursorState {
  scopeKey: string;
  offset: number;
  history: number[];
}

export interface MergedCoverageResult {
  unified?: CoverageSegment[];
  cpuOnly?: CoverageSegment[];
  memoryOnly?: CoverageSegment[];
}

export function weightedAverage(
  items: Array<{ value: number | null | undefined; weight: number }>,
): number | null {
  let num = 0;
  let den = 0;
  for (const item of items) {
    if (
      item.value !== null &&
      item.value !== undefined &&
      Number.isFinite(item.value) &&
      item.weight > 0
    ) {
      num += item.value * item.weight;
      den += item.weight;
    }
  }
  return den > 0 ? num / den : null;
}

function serializeCoverage(segments?: CoverageSegment[]): string {
  if (!segments || segments.length === 0) return '';
  return segments.map((s) => `${s.source}|${s.start}|${s.end}`).join(';');
}

/**
 * Deduplicates CPU and Memory coverage banners when both share the exact same segments,
 * while preserving resource-specific visibility whenever they diverge.
 */
export function mergeComputeCoverage(
  cpuCoverage?: CoverageSegment[],
  memoryCoverage?: CoverageSegment[],
): MergedCoverageResult {
  const cpuSig = serializeCoverage(cpuCoverage);
  const memSig = serializeCoverage(memoryCoverage);

  if (!cpuSig && !memSig) {
    return {};
  }
  if (cpuSig && !memSig) {
    return { unified: cpuCoverage };
  }
  if (!cpuSig && memSig) {
    return { unified: memoryCoverage };
  }
  if (cpuSig === memSig) {
    return { unified: cpuCoverage };
  }
  return {
    cpuOnly: cpuCoverage,
    memoryOnly: memoryCoverage,
  };
}

export function summarizeCpuHost(hostRows: CPUHostRow[]): CpuHostSummary {
  const util = weightedAverage(
    hostRows.map((h) => ({ value: h.utilization_percent, weight: h.observed_seconds })),
  );
  const idle = weightedAverage(
    hostRows.map((h) => ({ value: h.idle_percent, weight: h.observed_seconds })),
  );
  const iowait = weightedAverage(
    hostRows.map((h) => ({ value: h.iowait_percent, weight: h.observed_seconds })),
  );
  const totalObservedSeconds = hostRows.reduce(
    (sum, h) => sum + (Number.isFinite(h.observed_seconds) && h.observed_seconds > 0 ? h.observed_seconds : 0),
    0,
  );

  return {
    util,
    idle,
    iowait,
    hostCount: hostRows.length,
    totalObservedSeconds,
  };
}

export function summarizeCpuUsers(
  userRows: CPUUserRow[],
  hasError: boolean,
): CpuUserSummary {
  if (hasError && userRows.length === 0) {
    return {
      totalUserNs: 0n,
      totalSysNs: 0n,
      totalCoreHours: null,
      rowCount: 0,
    };
  }
  const totalUserNs = userRows.reduce((acc, r) => acc + parseBigIntOrZero(r.user_ns), 0n);
  const totalSysNs = userRows.reduce((acc, r) => acc + parseBigIntOrZero(r.system_ns), 0n);
  const totalCoreHours = nsToCoreHours(totalUserNs + totalSysNs) ?? 0;

  return {
    totalUserNs,
    totalSysNs,
    totalCoreHours,
    rowCount: userRows.length,
  };
}

export function summarizeMemoryHost(hostRows: MemoryHostRow[]): MemoryHostSummary {
  let totalAvgUsed = 0;
  let totalAvgCap = 0;
  let totalAvgSwapUsed = 0;
  let hasHostMem = false;
  let hasHostCap = false;
  let hasSwapUsed = false;
  let maxHostPeak: bigint | null = null;

  for (const h of hostRows) {
    if (
      h.average_used_bytes !== null &&
      h.average_used_bytes !== undefined &&
      Number.isFinite(h.average_used_bytes)
    ) {
      totalAvgUsed += h.average_used_bytes;
      hasHostMem = true;
    }
    if (
      h.average_total_bytes !== null &&
      h.average_total_bytes !== undefined &&
      Number.isFinite(h.average_total_bytes)
    ) {
      totalAvgCap += h.average_total_bytes;
      hasHostCap = true;
    }
    if (
      h.average_swap_used_bytes !== null &&
      h.average_swap_used_bytes !== undefined &&
      Number.isFinite(h.average_swap_used_bytes)
    ) {
      totalAvgSwapUsed += h.average_swap_used_bytes;
      hasSwapUsed = true;
    }
    const pk = parseBigIntStrict(h.peak_used_bytes);
    if (pk !== null && (maxHostPeak === null || pk > maxHostPeak)) {
      maxHostPeak = pk;
    }
  }

  const resolvedAvgUsed = hasHostMem ? totalAvgUsed : null;
  const resolvedAvgCap = hasHostCap && totalAvgCap > 0 ? totalAvgCap : null;
  const avgUsedPercent =
    resolvedAvgUsed !== null && resolvedAvgCap !== null
      ? (resolvedAvgUsed / resolvedAvgCap) * 100
      : null;

  return {
    totalAvgUsed: resolvedAvgUsed,
    totalAvgCap: resolvedAvgCap,
    avgUsedPercent,
    totalAvgSwapUsed: hasSwapUsed ? totalAvgSwapUsed : null,
    maxHostPeak,
    hostCount: hostRows.length,
  };
}

export function summarizeMemoryUsers(userRows: MemoryUserRow[]): MemoryUserSummary {
  let userGibHours = 0;
  let hasUserGib = false;
  let userSwapGibHours = 0;
  let hasUserSwap = false;
  let hasAnySwap = false;
  let maxUserPeakPss: bigint | null = null;

  for (const u of userRows) {
    if (u.gib_hours !== null && u.gib_hours !== undefined && Number.isFinite(u.gib_hours)) {
      userGibHours += u.gib_hours;
      hasUserGib = true;
    }
    if (
      u.swap_gib_hours !== null &&
      u.swap_gib_hours !== undefined &&
      Number.isFinite(u.swap_gib_hours)
    ) {
      userSwapGibHours += u.swap_gib_hours;
      hasUserSwap = true;
      hasAnySwap = true;
    }
    if (u.peak_swap_pss_bytes !== null && u.peak_swap_pss_bytes !== undefined) {
      hasAnySwap = true;
    }
    const pk = parseBigIntStrict(u.peak_pss_bytes);
    if (pk !== null && (maxUserPeakPss === null || pk > maxUserPeakPss)) {
      maxUserPeakPss = pk;
    }
  }

  return {
    userGibHours: hasUserGib ? userGibHours : null,
    userSwapGibHours: hasUserSwap ? userSwapGibHours : null,
    maxUserPeakPss,
    hasAnySwap,
    rowCount: userRows.length,
  };
}

export function buildCpuHostTrendChart(
  hostTrendRows: CPUHostRow[],
  locale: Locale = DEFAULT_LOCALE,
): {
  option: echarts.EChartsOption | null;
  timeline: string[];
} {
  if (hostTrendRows.length === 0) {
    return { option: null, timeline: [] };
  }
  const grouped = new Map<string, CPUHostRow[]>();
  for (const r of hostTrendRows) {
    const key = trendKey(r.bucket_start ?? r.hour);
    if (!key) continue;
    const list = grouped.get(key) ?? [];
    list.push(r);
    grouped.set(key, list);
  }
  const timeline = buildTrendTimeline(Array.from(grouped.keys()), hostTrendRows);
  if (timeline.length === 0) {
    return { option: null, timeline: [] };
  }

  const unobservedText = translate(locale, 'common.unobserved');

  const option: echarts.EChartsOption = {
    tooltip: {
      trigger: 'axis',
      valueFormatter: (val) =>
        val === null || val === undefined ? unobservedText : `${Number(val).toFixed(1)}%`,
    },
    legend: { top: 0, textStyle: { fontSize: 11 } },
    grid: { left: 48, right: 16, top: 34, bottom: 26 },
    xAxis: {
      type: 'category',
      data: trendLabels(timeline, hostTrendRows),
      axisLabel: { fontSize: 11, color: '#475569' },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 100,
      name: '%',
      nameTextStyle: { fontSize: 11, color: '#64748b' },
      axisLabel: { fontSize: 11, color: '#475569' },
    },
    series: [
      {
        name: translate(locale, 'cpu.series.hostUtil'),
        type: 'line',
        connectNulls: false,
        showSymbol: true,
        itemStyle: { color: '#1d4ed8' },
        lineStyle: { width: 2.2 },
        areaStyle: { color: 'rgba(29, 78, 216, 0.08)' },
        data: timeline.map((h) => {
          const list = grouped.get(h);
          return list
            ? weightedAverage(
                list.map((r) => ({ value: r.utilization_percent, weight: r.observed_seconds })),
              )
            : null;
        }),
      },
      {
        name: translate(locale, 'cpu.series.idle'),
        type: 'line',
        connectNulls: false,
        showSymbol: true,
        itemStyle: { color: '#16a34a' },
        lineStyle: { width: 1.5, type: 'dashed' },
        data: timeline.map((h) => {
          const list = grouped.get(h);
          return list
            ? weightedAverage(
                list.map((r) => ({ value: r.idle_percent, weight: r.observed_seconds })),
              )
            : null;
        }),
      },
      {
        name: translate(locale, 'cpu.series.iowait'),
        type: 'line',
        connectNulls: false,
        showSymbol: true,
        itemStyle: { color: '#d97706' },
        lineStyle: { width: 1.5 },
        data: timeline.map((h) => {
          const list = grouped.get(h);
          return list
            ? weightedAverage(
                list.map((r) => ({ value: r.iowait_percent, weight: r.observed_seconds })),
              )
            : null;
        }),
      },
    ],
  };

  return { option, timeline };
}

export function buildCpuUserRankChart(
  userRows: CPUUserRow[],
  serverMap: Map<string, ServerRow>,
  locale: Locale = DEFAULT_LOCALE,
): echarts.EChartsOption | null {
  if (userRows.length === 0) return null;
  const sorted = [...userRows]
    .sort((a, b) => b.core_hours - a.core_hours)
    .slice(0, 10)
    .reverse();

  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      valueFormatter: (val) => `${Number(val ?? 0).toFixed(3)} Core·h`,
    },
    legend: { top: 0, textStyle: { fontSize: 11 } },
    grid: { left: 108, right: 18, top: 34, bottom: 26 },
    xAxis: {
      type: 'value',
      name: 'Core·h',
      nameTextStyle: { fontSize: 11, color: '#64748b' },
      axisLabel: { fontSize: 11, color: '#475569' },
    },
    yAxis: {
      type: 'category',
      data: sorted.map((r) => formatUserIdentity(r, serverMap, locale)),
      axisLabel: { fontSize: 11, width: 96, overflow: 'truncate', color: '#334155' },
    },
    series: [
      {
        name: translate(locale, 'cpu.series.userCoreHours'),
        type: 'bar',
        stack: 'cpu',
        itemStyle: { color: '#1d4ed8' },
        data: sorted.map((r) => nsToCoreHours(r.user_ns) ?? 0),
      },
      {
        name: translate(locale, 'cpu.series.sysCoreHours'),
        type: 'bar',
        stack: 'cpu',
        itemStyle: { color: '#f59e0b' },
        data: sorted.map((r) => nsToCoreHours(r.system_ns) ?? 0),
      },
    ],
  };
}

export function buildMemoryHostTrendChart(
  hostTrendRows: MemoryHostRow[],
  locale: Locale = DEFAULT_LOCALE,
): {
  option: echarts.EChartsOption | null;
  timeline: string[];
} {
  if (hostTrendRows.length === 0) {
    return { option: null, timeline: [] };
  }
  const map = new Map<
    string,
    {
      used: number;
      hasUsed: boolean;
      total: number;
      hasTotal: boolean;
      swapUsed: number;
      hasSwapUsed: boolean;
    }
  >();

  for (const r of hostTrendRows) {
    const key = trendKey(r.bucket_start ?? r.hour);
    if (!key) continue;
    const cur = map.get(key) ?? {
      used: 0,
      hasUsed: false,
      total: 0,
      hasTotal: false,
      swapUsed: 0,
      hasSwapUsed: false,
    };
    if (
      r.average_used_bytes !== null &&
      r.average_used_bytes !== undefined &&
      Number.isFinite(r.average_used_bytes)
    ) {
      cur.used += r.average_used_bytes;
      cur.hasUsed = true;
    }
    if (
      r.average_total_bytes !== null &&
      r.average_total_bytes !== undefined &&
      Number.isFinite(r.average_total_bytes)
    ) {
      cur.total += r.average_total_bytes;
      cur.hasTotal = true;
    }
    if (
      r.average_swap_used_bytes !== null &&
      r.average_swap_used_bytes !== undefined &&
      Number.isFinite(r.average_swap_used_bytes)
    ) {
      cur.swapUsed += r.average_swap_used_bytes;
      cur.hasSwapUsed = true;
    }
    map.set(key, cur);
  }

  const timeline = buildTrendTimeline(Array.from(map.keys()), hostTrendRows);
  if (timeline.length === 0) {
    return { option: null, timeline: [] };
  }

  const unobservedText = translate(locale, 'common.unobserved');

  const option: echarts.EChartsOption = {
    tooltip: {
      trigger: 'axis',
      valueFormatter: (val) =>
        val === null || val === undefined ? unobservedText : `${Number(val).toFixed(2)} GiB`,
    },
    legend: { top: 0, textStyle: { fontSize: 11 } },
    grid: { left: 54, right: 16, top: 34, bottom: 26 },
    xAxis: {
      type: 'category',
      data: trendLabels(timeline, hostTrendRows),
      axisLabel: { fontSize: 11, color: '#475569' },
    },
    yAxis: {
      type: 'value',
      name: 'GiB',
      nameTextStyle: { fontSize: 11, color: '#64748b' },
      axisLabel: { fontSize: 11, color: '#475569' },
    },
    series: [
      {
        name: translate(locale, 'memory.series.hostAvgUsed'),
        type: 'line',
        connectNulls: false,
        showSymbol: true,
        itemStyle: { color: '#4f46e5' },
        lineStyle: { width: 2.2 },
        areaStyle: { color: 'rgba(79, 70, 229, 0.08)' },
        data: timeline.map((h) => {
          const entry = map.get(h);
          return entry && entry.hasUsed
            ? Number((entry.used / BYTES_PER_GIB).toFixed(2))
            : null;
        }),
      },
      {
        name: translate(locale, 'memory.series.hostAvgTotal'),
        type: 'line',
        connectNulls: false,
        showSymbol: false,
        itemStyle: { color: '#64748b' },
        lineStyle: { width: 1.4, type: 'dashed' },
        data: timeline.map((h) => {
          const entry = map.get(h);
          return entry && entry.hasTotal
            ? Number((entry.total / BYTES_PER_GIB).toFixed(2))
            : null;
        }),
      },
      {
        name: translate(locale, 'memory.series.hostAvgSwap'),
        type: 'line',
        connectNulls: false,
        showSymbol: true,
        itemStyle: { color: '#d97706' },
        lineStyle: { width: 1.5 },
        data: timeline.map((h) => {
          const entry = map.get(h);
          return entry && entry.hasSwapUsed
            ? Number((entry.swapUsed / BYTES_PER_GIB).toFixed(2))
            : null;
        }),
      },
    ],
  };

  return { option, timeline };
}

export function buildMemoryUserTrendChart(
  userTrendRows: MemoryUserRow[],
  locale: Locale = DEFAULT_LOCALE,
): {
  option: echarts.EChartsOption | null;
  timeline: string[];
} {
  if (userTrendRows.length === 0) {
    return { option: null, timeline: [] };
  }
  const map = new Map<
    string,
    { gibh: number; hasGibh: boolean; swapGibh: number; hasSwap: boolean }
  >();

  for (const r of userTrendRows) {
    const key = trendKey(r.bucket_start ?? r.hour);
    if (!key) continue;
    const cur = map.get(key) ?? {
      gibh: 0,
      hasGibh: false,
      swapGibh: 0,
      hasSwap: false,
    };
    if (r.gib_hours !== null && r.gib_hours !== undefined && Number.isFinite(r.gib_hours)) {
      cur.gibh += r.gib_hours;
      cur.hasGibh = true;
    }
    if (
      r.swap_gib_hours !== null &&
      r.swap_gib_hours !== undefined &&
      Number.isFinite(r.swap_gib_hours)
    ) {
      cur.swapGibh += r.swap_gib_hours;
      cur.hasSwap = true;
    }
    map.set(key, cur);
  }

  const timeline = buildTrendTimeline(Array.from(map.keys()), userTrendRows);
  if (timeline.length === 0) {
    return { option: null, timeline: [] };
  }

  const unobservedText = translate(locale, 'common.unobserved');

  const option: echarts.EChartsOption = {
    tooltip: {
      trigger: 'axis',
      valueFormatter: (val) =>
        val === null || val === undefined ? unobservedText : `${Number(val).toFixed(3)} GiB·h`,
    },
    legend: { top: 0, textStyle: { fontSize: 11 } },
    grid: { left: 54, right: 16, top: 34, bottom: 26 },
    xAxis: {
      type: 'category',
      data: trendLabels(timeline, userTrendRows),
      axisLabel: { fontSize: 11, color: '#475569' },
    },
    yAxis: {
      type: 'value',
      name: 'GiB·h',
      nameTextStyle: { fontSize: 11, color: '#64748b' },
      axisLabel: { fontSize: 11, color: '#475569' },
    },
    series: [
      {
        name: translate(locale, 'memory.series.userPss'),
        type: 'line',
        connectNulls: false,
        showSymbol: true,
        itemStyle: { color: '#0d9488' },
        lineStyle: { width: 2 },
        areaStyle: { color: 'rgba(13, 148, 136, 0.08)' },
        data: timeline.map((h) => {
          const entry = map.get(h);
          return entry && entry.hasGibh ? Number(entry.gibh.toFixed(3)) : null;
        }),
      },
      {
        name: translate(locale, 'memory.series.userSwapPss'),
        type: 'line',
        connectNulls: false,
        showSymbol: true,
        itemStyle: { color: '#b45309' },
        lineStyle: { width: 1.5, type: 'dashed' },
        data: timeline.map((h) => {
          const entry = map.get(h);
          return entry && entry.hasSwap ? Number(entry.swapGibh.toFixed(3)) : null;
        }),
      },
    ],
  };

  return { option, timeline };
}

function useIndependentPagination(scopeKey: string) {
  const [limit, setLimitState] = useState(DEFAULT_USER_PAGE_LIMIT);
  const fullScopeKey = `${scopeKey}|${limit}`;
  const [cursor, setCursor] = useState<OffsetCursorState>({
    scopeKey: fullScopeKey,
    offset: 0,
    history: [],
  });
  const [nextOffset, setNextOffset] = useState<number | undefined>();

  const offset = cursor.scopeKey === fullScopeKey ? cursor.offset : 0;
  const history = useMemo(
    () => (cursor.scopeKey === fullScopeKey ? cursor.history : []),
    [cursor, fullScopeKey],
  );

  const setLimit = useCallback((nextLimit: number) => {
    setLimitState(nextLimit);
  }, []);

  const resetFirst = useCallback(() => {
    setCursor({ scopeKey: fullScopeKey, offset: 0, history: [] });
  }, [fullScopeKey]);

  const goPrev = useCallback(() => {
    setCursor((prev) => {
      const activeHistory = prev.scopeKey === fullScopeKey ? prev.history : [];
      const prevOffset = activeHistory[activeHistory.length - 1] ?? 0;
      return {
        scopeKey: fullScopeKey,
        offset: prevOffset,
        history: activeHistory.slice(0, -1),
      };
    });
  }, [fullScopeKey]);

  const goNext = useCallback(() => {
    if (nextOffset === undefined) return;
    setCursor((prev) => {
      const activeOffset = prev.scopeKey === fullScopeKey ? prev.offset : 0;
      const activeHistory = prev.scopeKey === fullScopeKey ? prev.history : [];
      return {
        scopeKey: fullScopeKey,
        offset: nextOffset,
        history: [...activeHistory, activeOffset],
      };
    });
  }, [fullScopeKey, nextOffset]);

  return {
    offset,
    limit,
    history,
    nextOffset,
    setNextOffset,
    isPartialPage: nextOffset !== undefined || offset > 0,
    setLimit,
    resetFirst,
    goPrev,
    goNext,
  };
}

export function useCpuComputeData(
  query: ComputeQueryParams,
  refreshTick: number,
  onDataUpdated?: (date: Date) => void,
) {
  const { servers: serverIds, time: timeParams, users: userParams, hostKey, userKey } = query;

  const [hostRows, setHostRows] = useState<CPUHostRow[]>([]);
  const [hostTrendRows, setHostTrendRows] = useState<CPUHostRow[]>([]);
  const [hostCoverage, setHostCoverage] = useState<CoverageSegment[] | undefined>();
  const [hostTrendTruncated, setHostTrendTruncated] = useState(false);
  const [hostLoading, setHostLoading] = useState(false);
  const [hostError, setHostError] = useState<unknown>(null);

  const [userRows, setUserRows] = useState<CPUUserRow[]>([]);
  const [userCoverage, setUserCoverage] = useState<CoverageSegment[] | undefined>();
  const [userLoading, setUserLoading] = useState(false);
  const [userError, setUserError] = useState<unknown>(null);

  const pagination = useIndependentPagination(userKey);
  const { offset: userOffset, limit: userLimit, setNextOffset: setUserNextOffset } = pagination;

  useEffect(() => {
    const controller = new AbortController();
    setHostLoading(true);
    setHostError(null);

    Promise.all([
      apiClient.listCPUHosts(
        {
          ...timeParams,
          server_id: serverIds,
          group_by: 'total',
          limit: 1000,
          offset: 0,
        },
        controller.signal,
      ),
      apiClient.listCPUHosts(
        {
          ...timeParams,
          server_id: serverIds,
          group_by: 'trend',
          limit: 1000,
          offset: 0,
        },
        controller.signal,
      ),
    ])
      .then(([totalRes, trendRes]) => {
        if (controller.signal.aborted) return;
        setHostRows(totalRes.rows);
        setHostCoverage(totalRes.coverage ?? trendRes.coverage);
        setHostTrendRows(trendRes.rows);
        setHostTrendTruncated(trendRes.next_offset !== undefined);
        setHostLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setHostError(err);
        setHostLoading(false);
      });

    return () => controller.abort();
    // hostKey captures servers + time params cleanly so user-only filter changes skip host refetches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostKey, refreshTick]);

  useEffect(() => {
    const controller = new AbortController();
    setUserLoading(true);
    setUserError(null);

    apiClient
      .listCPUUsers(
        {
          ...timeParams,
          ...userParams,
          server_id: serverIds,
          group_by: 'total',
          limit: userLimit,
          offset: userOffset,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setUserRows(res.rows);
        setUserCoverage(res.coverage);
        setUserNextOffset(res.next_offset);
        setUserLoading(false);
        onDataUpdated?.(new Date());
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setUserError(err);
        setUserLoading(false);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userKey, userLimit, userOffset, refreshTick, onDataUpdated, setUserNextOffset]);

  const hostSummary = useMemo(() => summarizeCpuHost(hostRows), [hostRows]);
  const userSummary = useMemo(
    () => summarizeCpuUsers(userRows, Boolean(userError)),
    [userRows, userError],
  );
  const tableRows = useMemo<CPUUserTableRow[]>(
    () =>
      userRows.map((row, idx) => ({
        ...row,
        _key: `${row.server_id ?? 'm'}-${row.uid ?? 'u'}-${row.username ?? 'n'}-${idx}`,
      })),
    [userRows],
  );

  return {
    hostRows,
    hostTrendRows,
    hostTrendTruncated,
    hostLoading,
    hostError,
    hostSummary,
    userRows,
    tableRows,
    userSummary,
    userLoading,
    userError,
    coverage: userCoverage ?? hostCoverage,
    loading: hostLoading || userLoading,
    pagination: {
      offset: pagination.offset,
      limit: pagination.limit,
      nextOffset: pagination.nextOffset,
      isPartialPage: pagination.isPartialPage,
      setLimit: pagination.setLimit,
      resetFirst: pagination.resetFirst,
      goPrev: pagination.goPrev,
      goNext: pagination.goNext,
    } satisfies IndependentPaginationState,
  };
}

export function useMemoryComputeData(
  query: ComputeQueryParams,
  refreshTick: number,
  onDataUpdated?: (date: Date) => void,
) {
  const { servers: serverIds, time: timeParams, users: userParams, hostKey, userKey } = query;

  const [hostRows, setHostRows] = useState<MemoryHostRow[]>([]);
  const [hostTrendRows, setHostTrendRows] = useState<MemoryHostRow[]>([]);
  const [hostCoverage, setHostCoverage] = useState<CoverageSegment[] | undefined>();
  const [hostTrendTruncated, setHostTrendTruncated] = useState(false);
  const [hostLoading, setHostLoading] = useState(false);
  const [hostError, setHostError] = useState<unknown>(null);

  const [userRows, setUserRows] = useState<MemoryUserRow[]>([]);
  const [userCoverage, setUserCoverage] = useState<CoverageSegment[] | undefined>();
  const [userLoading, setUserLoading] = useState(false);
  const [userError, setUserError] = useState<unknown>(null);

  const [userTrendRows, setUserTrendRows] = useState<MemoryUserRow[]>([]);
  const [userTrendTruncated, setUserTrendTruncated] = useState(false);
  const [userTrendLoading, setUserTrendLoading] = useState(false);
  const [userTrendError, setUserTrendError] = useState<unknown>(null);

  const pagination = useIndependentPagination(userKey);
  const { offset: userOffset, limit: userLimit, setNextOffset: setUserNextOffset } = pagination;

  useEffect(() => {
    const controller = new AbortController();
    setHostLoading(true);
    setHostError(null);

    Promise.all([
      apiClient.listMemoryHosts(
        {
          ...timeParams,
          server_id: serverIds,
          group_by: 'total',
          limit: 1000,
          offset: 0,
        },
        controller.signal,
      ),
      apiClient.listMemoryHosts(
        {
          ...timeParams,
          server_id: serverIds,
          group_by: 'trend',
          limit: 1000,
          offset: 0,
        },
        controller.signal,
      ),
    ])
      .then(([totalRes, trendRes]) => {
        if (controller.signal.aborted) return;
        setHostRows(totalRes.rows);
        setHostCoverage(totalRes.coverage ?? trendRes.coverage);
        setHostTrendRows(trendRes.rows);
        setHostTrendTruncated(trendRes.next_offset !== undefined);
        setHostLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setHostError(err);
        setHostLoading(false);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostKey, refreshTick]);

  // User PSS summary table (independent offset/limit pagination)
  useEffect(() => {
    const controller = new AbortController();
    setUserLoading(true);
    setUserError(null);

    apiClient
      .listMemoryUsers(
        {
          ...timeParams,
          ...userParams,
          server_id: serverIds,
          group_by: 'total',
          limit: userLimit,
          offset: userOffset,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setUserRows(res.rows);
        setUserCoverage(res.coverage);
        setUserNextOffset(res.next_offset);
        setUserLoading(false);
        onDataUpdated?.(new Date());
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setUserError(err);
        setUserLoading(false);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userKey, userLimit, userOffset, refreshTick, onDataUpdated, setUserNextOffset]);

  // User PSS trend (decoupled from table pagination so paging does not reload the chart)
  useEffect(() => {
    const controller = new AbortController();
    setUserTrendLoading(true);
    setUserTrendError(null);

    apiClient
      .listMemoryUsers(
        {
          ...timeParams,
          ...userParams,
          server_id: serverIds,
          group_by: 'trend',
          limit: 1000,
          offset: 0,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setUserTrendRows(res.rows);
        setUserTrendTruncated(res.next_offset !== undefined);
        setUserTrendLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setUserTrendError(err);
        setUserTrendLoading(false);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userKey, refreshTick]);

  const hostSummary = useMemo(() => summarizeMemoryHost(hostRows), [hostRows]);
  const userSummary = useMemo(() => summarizeMemoryUsers(userRows), [userRows]);
  const tableRows = useMemo<MemoryUserTableRow[]>(
    () =>
      userRows.map((row, idx) => ({
        ...row,
        _key: `${row.server_id ?? 'm'}-${row.uid ?? 'u'}-${row.username ?? 'n'}-${idx}`,
      })),
    [userRows],
  );

  return {
    hostRows,
    hostTrendRows,
    hostTrendTruncated,
    hostLoading,
    hostError,
    hostSummary,
    userRows,
    tableRows,
    userSummary,
    userLoading,
    userError,
    userTrendRows,
    userTrendTruncated,
    userTrendLoading,
    userTrendError,
    coverage: userCoverage ?? hostCoverage,
    loading: hostLoading || userLoading || userTrendLoading,
    pagination: {
      offset: pagination.offset,
      limit: pagination.limit,
      nextOffset: pagination.nextOffset,
      isPartialPage: pagination.isPartialPage,
      setLimit: pagination.setLimit,
      resetFirst: pagination.resetFirst,
      goPrev: pagination.goPrev,
      goNext: pagination.goNext,
    } satisfies IndependentPaginationState,
  };
}
