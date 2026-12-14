import { useCallback, useEffect, useMemo, useState } from 'react';
import { Input, Table, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type * as echarts from 'echarts';
import { SearchOutlined } from '@ant-design/icons';
import { apiClient, isAbortError } from '../api/client';
import type {
  CoverageSegment,
  NetworkRow,
  ServerRow,
} from '../api/types';
import { CoverageBanner } from '../components/CoverageBanner';
import { GlobalFilterBar } from '../components/GlobalFilterBar';
import { MetricCard } from '../components/MetricCard';
import { PaginationBar } from '../components/PaginationBar';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { TrendChart } from '../components/TrendChart';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useSharedFilters } from '../hooks/useSharedFilters';
import { useUserCandidates } from '../hooks/useUserCandidates';
import { formatErrorMessage, useI18n } from '../i18n';
import {
  bigIntBytesToUnitNumber,
  compareBigInts,
  formatBytesBigInt,
  formatExactBytes,
  parseBigIntOrZero,
  pickByteChartUnit,
} from '../utils/bigint';
import {
  formatServerName,
  formatUserIdentity,
} from '../utils/identity';
import { toApiTimeParams, toApiUserParams } from '../utils/queryState';
import { alignRangeToWholeHours } from '../utils/time';
import {
  buildTrendTimeline,
  trendGrainLabel,
  trendKey,
  trendLabels,
  trendPointRange,
} from '../utils/trend';

export interface NetworkPageProps {
  servers: ServerRow[];
  serverMap: Map<string, ServerRow>;
  serversLoading: boolean;
  onDataUpdated?: (date: Date) => void;
}

interface NetworkRowWithTotals extends NetworkRow {
  _key: string;
  _v4Down: bigint;
  _v4Up: bigint;
  _v6Down: bigint;
  _v6Up: bigint;
  _unkDown: bigint;
  _unkUp: bigint;
  _total: bigint;
  _identity: string;
  _serverLabel: string;
}

const DEFAULT_SUMMARY_LIMIT = 200;

export function NetworkPage({
  servers,
  serverMap,
  serversLoading,
  onDataUpdated,
}: NetworkPageProps) {
  const { locale, t } = useI18n();
  const { filters, updateFilters } = useSharedFilters();

  const [tableSearch, setTableSearch] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  // Summary state
  const [summaryLimit, setSummaryLimit] = useState(DEFAULT_SUMMARY_LIMIT);
  const [summaryOffset, setSummaryOffset] = useState(0);
  const [summaryOffsetHistory, setSummaryOffsetHistory] = useState<number[]>([]);
  const [summaryRows, setSummaryRows] = useState<NetworkRow[]>([]);
  const [summaryCoverage, setSummaryCoverage] = useState<CoverageSegment[] | undefined>();
  const [summaryNextOffset, setSummaryNextOffset] = useState<number | undefined>();
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<unknown>(null);

  // Trend state
  const [trendRows, setTrendRows] = useState<NetworkRow[]>([]);
  const [trendTruncated, setTrendTruncated] = useState(false);
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendError, setTrendError] = useState<unknown>(null);

  // Debounce rapidly changing filters on Network page (merges consecutive checkbox/time edits)
  const filterSignature = useMemo(
    () =>
      JSON.stringify({
        servers: filters.servers,
        userMode: filters.userMode,
        uids: filters.uids,
        username: filters.username,
        timeMode: filters.timeMode,
        preset: filters.preset,
        start: filters.start,
        end: filters.end,
        scope: filters.scope,
      }),
    [filters],
  );
  const debouncedSignature = useDebouncedValue(filterSignature, 260);
  const debouncedFilters = useMemo(() => filters, [debouncedSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  const debouncedTimeParams = useMemo(() => toApiTimeParams(debouncedFilters), [debouncedFilters]);
  const debouncedUserParams = useMemo(() => toApiUserParams(debouncedFilters), [debouncedFilters]);

  // Reset pagination whenever debounced query filters
  useEffect(() => {
    setSummaryOffset(0);
    setSummaryOffsetHistory([]);
  }, [debouncedSignature, summaryLimit]);

  // Fetch /api/v1/users independently of address scope
  const {
    candidates,
    loading: candidatesLoading,
    hasMore: candidatesHasMore,
  } = useUserCandidates(debouncedFilters.servers, debouncedTimeParams, true, refreshTick);

  // Fetch Network Summary (group_by=total) & Trend (group_by=trend)
  useEffect(() => {
    const controller = new AbortController();
    const serverIds =
      debouncedFilters.servers.length > 0 ? debouncedFilters.servers : undefined;

    setSummaryLoading(true);
    setSummaryError(null);

    apiClient
      .listNetwork(
        {
          ...debouncedTimeParams,
          ...debouncedUserParams,
          server_id: serverIds,
          scope: debouncedFilters.scope,
          group_by: 'total',
          limit: summaryLimit,
          offset: summaryOffset,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setSummaryRows(res.rows);
        setSummaryCoverage(res.coverage);
        setSummaryNextOffset(res.next_offset);
        setSummaryLoading(false);
        onDataUpdated?.(new Date());
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setSummaryError(err);
        setSummaryLoading(false);
      });

    return () => controller.abort();
  }, [
    debouncedFilters.servers,
    debouncedFilters.scope,
    debouncedTimeParams,
    debouncedUserParams,
    summaryLimit,
    summaryOffset,
    refreshTick,
    onDataUpdated,
  ]);

  // Fetch Trend only when filters change (not on summary table page changes)
  useEffect(() => {
    const controller = new AbortController();
    const serverIds =
      debouncedFilters.servers.length > 0 ? debouncedFilters.servers : undefined;

    setTrendLoading(true);
    setTrendError(null);

    apiClient
      .listNetwork(
        {
          ...debouncedTimeParams,
          ...debouncedUserParams,
          server_id: serverIds,
          scope: debouncedFilters.scope,
          group_by: 'trend',
          limit: 1000,
          offset: 0,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setTrendRows(res.rows);
        setTrendTruncated(res.next_offset !== undefined);
        setTrendLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setTrendError(err);
        setTrendLoading(false);
      });

    return () => controller.abort();
  }, [
    debouncedFilters.servers,
    debouncedFilters.scope,
    debouncedTimeParams,
    debouncedUserParams,
    refreshTick,
  ]);

  const enrichedSummaryRows = useMemo<NetworkRowWithTotals[]>(() => {
    return summaryRows.map((row, idx) => {
      const v4Down = parseBigIntOrZero(row.ipv4_down_bytes);
      const v4Up = parseBigIntOrZero(row.ipv4_up_bytes);
      const v6Down = parseBigIntOrZero(row.ipv6_down_bytes);
      const v6Up = parseBigIntOrZero(row.ipv6_up_bytes);
      const unkDown = parseBigIntOrZero(row.unknown_down_bytes);
      const unkUp = parseBigIntOrZero(row.unknown_up_bytes);
      const total = v4Down + v4Up + v6Down + v6Up + unkDown + unkUp;
      const identity = formatUserIdentity(row, serverMap, locale);
      const serverLabel = formatServerName(row.server_id, serverMap, locale);

      return {
        ...row,
        _key: `${row.server_id ?? 'merged'}-${row.uid ?? 'none'}-${row.username ?? 'none'}-${idx}`,
        _v4Down: v4Down,
        _v4Up: v4Up,
        _v6Down: v6Down,
        _v6Up: v6Up,
        _unkDown: unkDown,
        _unkUp: unkUp,
        _total: total,
        _identity: identity,
        _serverLabel: serverLabel,
      };
    });
  }, [summaryRows, serverMap, locale]);

  // Synchronized client-side table search (keeps KPI cards & table footer aligned with displayed rows)
  const filteredSummaryRows = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return enrichedSummaryRows;
    return enrichedSummaryRows.filter((row) => {
      const haystack = [
        row._identity,
        row.username ?? '',
        row.uid !== null && row.uid !== undefined ? String(row.uid) : '',
        row._serverLabel,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [enrichedSummaryRows, tableSearch]);

  // Exact BigInt sums matching filteredSummaryRows
  const totals = useMemo(() => {
    let v4Down = 0n;
    let v4Up = 0n;
    let v6Down = 0n;
    let v6Up = 0n;
    let unkDown = 0n;
    let unkUp = 0n;

    for (const r of filteredSummaryRows) {
      v4Down += r._v4Down;
      v4Up += r._v4Up;
      v6Down += r._v6Down;
      v6Up += r._v6Up;
      unkDown += r._unkDown;
      unkUp += r._unkUp;
    }

    return {
      v4Down,
      v4Up,
      v6Down,
      v6Up,
      unkDown,
      unkUp,
      unkTotal: unkDown + unkUp,
      grandTotal: v4Down + v4Up + v6Down + v6Up + unkDown + unkUp,
    };
  }, [filteredSummaryRows]);

  const isPartialPage = summaryNextOffset !== undefined || summaryOffset > 0;
  // Trend ECharts option (with connectNulls: false to reveal true gaps!)
  const { trendOption, trendTimeline } = useMemo(() => {
    if (trendRows.length === 0) {
      return { trendOption: null as echarts.EChartsOption | null, trendTimeline: [] as string[] };
    }

    const bucketMap = new Map<
      string,
      { v4Down: bigint; v4Up: bigint; v6Down: bigint; v6Up: bigint }
    >();

    for (const r of trendRows) {
      const key = trendKey(r.bucket_start ?? r.hour);
      if (!key) continue;
      const cur = bucketMap.get(key) ?? { v4Down: 0n, v4Up: 0n, v6Down: 0n, v6Up: 0n };
      cur.v4Down += parseBigIntOrZero(r.ipv4_down_bytes);
      cur.v4Up += parseBigIntOrZero(r.ipv4_up_bytes);
      cur.v6Down += parseBigIntOrZero(r.ipv6_down_bytes);
      cur.v6Up += parseBigIntOrZero(r.ipv6_up_bytes);
      bucketMap.set(key, cur);
    }

    const timeline = buildTrendTimeline(Array.from(bucketMap.keys()), trendRows);
    if (timeline.length === 0) {
      return { trendOption: null as echarts.EChartsOption | null, trendTimeline: [] as string[] };
    }

    const allBytes: bigint[] = [];
    for (const v of bucketMap.values()) {
      allBytes.push(v.v4Down, v.v4Up, v.v6Down, v.v6Up);
    }
    const { unit, power } = pickByteChartUnit(allBytes);
    const unobservedText = t('common.unobserved');

    const v4DownSeries = timeline.map((h) => {
      const entry = bucketMap.get(h);
      return entry ? bigIntBytesToUnitNumber(entry.v4Down, power) : null;
    });
    const v4UpSeries = timeline.map((h) => {
      const entry = bucketMap.get(h);
      return entry ? bigIntBytesToUnitNumber(entry.v4Up, power) : null;
    });
    const v6DownSeries = timeline.map((h) => {
      const entry = bucketMap.get(h);
      return entry ? bigIntBytesToUnitNumber(entry.v6Down, power) : null;
    });
    const v6UpSeries = timeline.map((h) => {
      const entry = bucketMap.get(h);
      return entry ? bigIntBytesToUnitNumber(entry.v6Up, power) : null;
    });

    const option: echarts.EChartsOption = {
      tooltip: {
        trigger: 'axis',
        valueFormatter: (val) => {
          if (val === null || val === undefined) return unobservedText;
          if (val === 0) return formatExactBytes(0n);
          return `${Number(val).toFixed(3)} ${unit}`;
        },
      },
      legend: {
        top: 0,
        textStyle: { fontSize: 11 },
      },
      grid: { left: 56, right: 16, top: 34, bottom: 28 },
      xAxis: {
        type: 'category',
        data: trendLabels(timeline, trendRows),
        axisLabel: { fontSize: 11, color: '#475569' },
      },
      yAxis: {
        type: 'value',
        name: unit,
        nameTextStyle: { fontSize: 11, color: '#64748b' },
        axisLabel: { fontSize: 11, color: '#475569' },
      },
      series: [
        {
          name: t('network.ipv4Down'),
          type: 'line',
          data: v4DownSeries,
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#1677ff' },
          lineStyle: { width: 2.2 },
          areaStyle: { color: 'rgba(22, 119, 255, 0.11)' },
        },
        {
          name: t('network.ipv4Up'),
          type: 'line',
          data: v4UpSeries,
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#10b981' },
          lineStyle: { width: 1.6 },
        },
        {
          name: t('network.ipv6Down'),
          type: 'line',
          data: v6DownSeries,
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#0ea5e9' },
          lineStyle: { width: 1.6 },
        },
        {
          name: t('network.ipv6Up'),
          type: 'line',
          data: v6UpSeries,
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#f59e0b' },
          lineStyle: { width: 1.6 },
        },
      ],
    };

    return { trendOption: option, trendTimeline: timeline };
  }, [trendRows, t]);

  // Top 10 users horizontal bar chart
  const rankOption = useMemo<echarts.EChartsOption | null>(() => {
    if (filteredSummaryRows.length === 0) return null;
    const sorted = [...filteredSummaryRows]
      .sort((a, b) =>
        filters.scope === 'public'
          ? compareBigInts(b._v4Down, a._v4Down)
          : compareBigInts(b._total, a._total),
      )
      .slice(0, 10)
      .reverse();

    const { unit, power } = pickByteChartUnit(
      sorted.flatMap((r) => [r._v4Down, r._v4Up, r._v6Down, r._v6Up]),
    );

    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (val) => `${Number(val ?? 0).toFixed(3)} ${unit}`,
      },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 108, right: 18, top: 34, bottom: 24 },
      xAxis: {
        type: 'value',
        name: unit,
        nameTextStyle: { fontSize: 11, color: '#64748b' },
        axisLabel: { fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        data: sorted.map((r) => r._identity),
        axisLabel: {
          fontSize: 11,
          width: 96,
          overflow: 'truncate',
        },
      },
      series: [
        {
          name: t('network.ipv4Down'),
          type: 'bar',
          stack: 'traffic',
          itemStyle: { color: '#1677ff' },
          data: sorted.map((r) => bigIntBytesToUnitNumber(r._v4Down, power)),
        },
        {
          name: t('network.ipv4Up'),
          type: 'bar',
          stack: 'traffic',
          itemStyle: { color: '#10b981' },
          data: sorted.map((r) => bigIntBytesToUnitNumber(r._v4Up, power)),
        },
        {
          name: t('network.ipv6Down'),
          type: 'bar',
          stack: 'traffic',
          itemStyle: { color: '#0ea5e9' },
          data: sorted.map((r) => bigIntBytesToUnitNumber(r._v6Down, power)),
        },
        {
          name: t('network.ipv6Up'),
          type: 'bar',
          stack: 'traffic',
          itemStyle: { color: '#f59e0b' },
          data: sorted.map((r) => bigIntBytesToUnitNumber(r._v6Up, power)),
        },
      ],
    };
  }, [filteredSummaryRows, filters.scope, t]);

  const handleTrendPointClick = useCallback(
    (point: { dataIndex: number }) => {
      const key = trendTimeline[point.dataIndex];
      const range = key ? trendPointRange(trendRows, key, filters) : null;
      if (range) updateFilters(range);
    },
    [trendRows, trendTimeline, filters, updateFilters],
  );

  const handleAlignWholeHours = useCallback(() => {
    if (filters.timeMode !== 'custom' || !filters.start || !filters.end) return;
    const aligned = alignRangeToWholeHours(filters.start, filters.end);
    if (aligned) {
      updateFilters({
        timeMode: 'custom',
        start: aligned.start,
        end: aligned.end,
      });
    }
  }, [filters.timeMode, filters.start, filters.end, updateFilters]);

  const hasUnknownTraffic = totals.unkTotal > 0n;
  const isPublicScope = filters.scope === 'public';

  const summaryColumns = useMemo<ColumnsType<NetworkRowWithTotals>>(() => {
    const cols: ColumnsType<NetworkRowWithTotals> = [
      {
        title: t('network.colUser'),
        key: 'user',
        fixed: 'left',
        width: 190,
        render: (_, row) => row._identity,
      },
      {
        title: t('network.colServer'),
        key: 'server',
        width: 130,
        render: (_, row) => (
          <Typography.Text style={{ fontSize: 12 }}>{row._serverLabel}</Typography.Text>
        ),
      },
      {
        title: isPublicScope ? t('network.ipv4DownBilling') : t('network.ipv4Down'),
        dataIndex: 'ipv4_down_bytes',
        key: 'ipv4_down_bytes',
        align: 'right',
        width: 165,
        defaultSortOrder: 'descend',
        sorter: (a, b) => compareBigInts(a._v4Down, b._v4Down),
        onHeaderCell: () => ({
          className: isPublicScope ? 'icps-billing-header' : undefined,
        }),
        onCell: () => ({
          className: isPublicScope ? 'icps-billing-cell tabular-nums' : 'tabular-nums',
        }),
        render: (_, row) => (
          <Tooltip title={formatExactBytes(row._v4Down)}>
            <span>{formatBytesBigInt(row._v4Down)}</span>
          </Tooltip>
        ),
      },
      {
        title: t('network.ipv4Up'),
        dataIndex: 'ipv4_up_bytes',
        key: 'ipv4_up_bytes',
        align: 'right',
        width: 130,
        sorter: (a, b) => compareBigInts(a._v4Up, b._v4Up),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (_, row) => (
          <Tooltip title={formatExactBytes(row._v4Up)}>
            <span>{formatBytesBigInt(row._v4Up)}</span>
          </Tooltip>
        ),
      },
      {
        title: t('network.ipv6Down'),
        dataIndex: 'ipv6_down_bytes',
        key: 'ipv6_down_bytes',
        align: 'right',
        width: 130,
        sorter: (a, b) => compareBigInts(a._v6Down, b._v6Down),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (_, row) => (
          <Tooltip title={formatExactBytes(row._v6Down)}>
            <span>{formatBytesBigInt(row._v6Down)}</span>
          </Tooltip>
        ),
      },
      {
        title: t('network.ipv6Up'),
        dataIndex: 'ipv6_up_bytes',
        key: 'ipv6_up_bytes',
        align: 'right',
        width: 130,
        sorter: (a, b) => compareBigInts(a._v6Up, b._v6Up),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (_, row) => (
          <Tooltip title={formatExactBytes(row._v6Up)}>
            <span>{formatBytesBigInt(row._v6Up)}</span>
          </Tooltip>
        ),
      },
    ];

    if (hasUnknownTraffic) {
      cols.push({
        title: t('network.unknownFamily'),
        key: 'unknown',
        align: 'right',
        width: 135,
        sorter: (a, b) => compareBigInts(a._unkDown + a._unkUp, b._unkDown + b._unkUp),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (_, row) => (
          <Tooltip
            title={t('network.unknownFamilyTooltip', {
              down: formatExactBytes(row._unkDown),
              up: formatExactBytes(row._unkUp),
            })}
          >
            <span>{formatBytesBigInt(row._unkDown + row._unkUp)}</span>
          </Tooltip>
        ),
      });
    }

    cols.push({
      title: t('network.total'),
      key: 'total',
      align: 'right',
      width: 135,
      sorter: (a, b) => compareBigInts(a._total, b._total),
      onCell: () => ({ className: 'tabular-nums', style: { fontWeight: 600 } }),
      render: (_, row) => (
        <Tooltip title={formatExactBytes(row._total)}>
          <span>{formatBytesBigInt(row._total)}</span>
        </Tooltip>
      ),
    });

    return cols;
  }, [isPublicScope, hasUnknownTraffic, t]);

  const isUserCleared =
    !filters.username.trim() && filters.userMode === 'selected' && filters.uids.length === 0;

  const summaryErrorText = summaryError
    ? formatErrorMessage(summaryError, t, 'error.loadNetworkSummaryFailed')
    : null;
  const trendErrorText = trendError
    ? formatErrorMessage(trendError, t, 'error.loadNetworkTrendFailed')
    : null;

  return (
    <div>
      <GlobalFilterBar
        filters={filters}
        onChange={updateFilters}
        servers={servers}
        serverMap={serverMap}
        serversLoading={serversLoading}
        candidates={candidates}
        candidatesLoading={candidatesLoading}
        candidatesHasMore={candidatesHasMore}
        showUsers
        showTimeRange
        showScope
        onRefresh={() => setRefreshTick((tick) => tick + 1)}
        loading={summaryLoading || trendLoading}
      />

      <CoverageBanner
        coverage={summaryCoverage}
        onAlignToWholeHours={
          filters.timeMode === 'custom' ? handleAlignWholeHours : undefined
        }
      />

      {summaryErrorText ? (
        <ErrorAlert
          message={t('error.loadNetworkSummaryFailed')}
          description={summaryErrorText}
          onRetry={() => setRefreshTick((tick) => tick + 1)}
        />
      ) : null}

      {/* 4 Traffic KPI Cards (BigInt exact) */}
      <div className="icps-metric-grid">
        <MetricCard
          label={t('network.ipv4Down')}
          value={formatBytesBigInt(totals.v4Down)}
          exactTooltip={formatExactBytes(totals.v4Down)}
          highlight={isPublicScope}
          badge={isPublicScope ? t('network.billingBadge') : undefined}
          helpText={t('network.ipv4DownHelp')}
          loading={summaryLoading}
        />
        <MetricCard
          label={t('network.ipv4Up')}
          value={formatBytesBigInt(totals.v4Up)}
          exactTooltip={formatExactBytes(totals.v4Up)}
          loading={summaryLoading}
        />
        <MetricCard
          label={t('network.ipv6Down')}
          value={formatBytesBigInt(totals.v6Down)}
          exactTooltip={formatExactBytes(totals.v6Down)}
          loading={summaryLoading}
        />
        <MetricCard
          label={t('network.ipv6Up')}
          value={formatBytesBigInt(totals.v6Up)}
          exactTooltip={formatExactBytes(totals.v6Up)}
          subtitle={
            hasUnknownTraffic
              ? t('network.unknownFamilySubtitle', { amount: formatBytesBigInt(totals.unkTotal) })
              : undefined
          }
          loading={summaryLoading}
        />
      </div>

      {/* Trend & Rank Charts */}
      <div className="icps-charts-row">
        <div className="icps-panel" style={{ marginBottom: 0 }}>
          <div className="icps-panel-header">
            <div>
              <h2 className="icps-panel-title">{t('network.trendTitle')}</h2>
              <span className="icps-panel-subtitle">
                {t('network.trendSubtitle', {
                  grain: trendGrainLabel(trendRows, locale),
                  truncated: trendTruncated ? t('common.trendTruncatedSuffix') : '',
                })}
              </span>
            </div>
          </div>
          {trendErrorText ? (
            <ErrorAlert
              message={t('error.loadNetworkTrendFailed')}
              description={trendErrorText}
              onRetry={() => setRefreshTick((tick) => tick + 1)}
            />
          ) : (
            <TrendChart
              option={trendOption}
              loading={trendLoading}
              emptyTitle={
                isUserCleared ? t('network.emptyUserClearedTitle') : t('network.emptyTrendTitle')
              }
              emptyDescription={
                isUserCleared ? t('network.emptyUserClearedDesc') : t('network.emptyTrendDesc')
              }
              onPointClick={handleTrendPointClick}
            />
          )}
        </div>

        <div className="icps-panel" style={{ marginBottom: 0 }}>
          <div className="icps-panel-header">
            <div>
              <h2 className="icps-panel-title">
                {t('network.rankTitle', {
                  basis: isPublicScope
                    ? t('network.rankBasis.ipv4Down')
                    : t('network.rankBasis.total'),
                })}
              </h2>
            </div>
          </div>
          <TrendChart
            option={rankOption}
            loading={summaryLoading}
            emptyTitle={t('network.emptyRankTitle')}
            emptyDescription={t('network.emptyRankDesc')}
          />
        </div>
      </div>

      {/* User Summary Table */}
      <div className="icps-panel" style={{ marginTop: 12 }}>
        <div className="icps-panel-header">
          <div>
            <h2 className="icps-panel-title">{t('network.tableTitle')}</h2>
          </div>
          <Input
            allowClear
            size="small"
            style={{ width: 240 }}
            prefix={<SearchOutlined className="icps-search-icon" />}
            placeholder={t('network.tableSearchPlaceholder')}
            aria-label={t('network.tableSearchAria')}
            value={tableSearch}
            onChange={(e) => setTableSearch(e.target.value)}
          />
        </div>

        <Table<NetworkRowWithTotals>
          rowKey="_key"
          size="small"
          loading={summaryLoading}
          columns={summaryColumns}
          dataSource={filteredSummaryRows}
          pagination={false}
          scroll={{ x: 960 }}
          locale={{
            emptyText: isUserCleared ? (
              <EmptyState
                title={t('network.tableEmptyClearedTitle')}
                description={t('network.tableEmptyClearedDesc')}
              />
            ) : (
              <EmptyState
                title={t('network.tableEmptyTitle')}
                description={t('network.tableEmptyDesc')}
              />
            ),
          }}
          summary={() =>
            filteredSummaryRows.length > 0 ? (
              <Table.Summary fixed>
                <Table.Summary.Row className="icps-table-summary-row">
                  <Table.Summary.Cell index={0}>
                    {t(isPartialPage ? 'network.summaryRowPartial' : 'network.summaryRowAll', {
                      count: filteredSummaryRows.length,
                    })}
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={1}>
                    {isPartialPage
                      ? t('network.summaryStatusPartial')
                      : t('network.summaryStatusAll')}
                  </Table.Summary.Cell>
                  <Table.Summary.Cell
                    index={2}
                    align="right"
                    className={isPublicScope ? 'icps-billing-cell tabular-nums' : 'tabular-nums'}
                  >
                    <Tooltip title={formatExactBytes(totals.v4Down)}>
                      <span>{formatBytesBigInt(totals.v4Down)}</span>
                    </Tooltip>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={3} align="right" className="tabular-nums">
                    <Tooltip title={formatExactBytes(totals.v4Up)}>
                      <span>{formatBytesBigInt(totals.v4Up)}</span>
                    </Tooltip>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={4} align="right" className="tabular-nums">
                    <Tooltip title={formatExactBytes(totals.v6Down)}>
                      <span>{formatBytesBigInt(totals.v6Down)}</span>
                    </Tooltip>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={5} align="right" className="tabular-nums">
                    <Tooltip title={formatExactBytes(totals.v6Up)}>
                      <span>{formatBytesBigInt(totals.v6Up)}</span>
                    </Tooltip>
                  </Table.Summary.Cell>
                  {hasUnknownTraffic ? (
                    <Table.Summary.Cell index={6} align="right" className="tabular-nums">
                      {formatBytesBigInt(totals.unkTotal)}
                    </Table.Summary.Cell>
                  ) : null}
                  <Table.Summary.Cell
                    index={hasUnknownTraffic ? 7 : 6}
                    align="right"
                    className="tabular-nums"
                  >
                    <Tooltip title={formatExactBytes(totals.grandTotal)}>
                      <span>{formatBytesBigInt(totals.grandTotal)}</span>
                    </Tooltip>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={hasUnknownTraffic ? 8 : 7} />
                </Table.Summary.Row>
              </Table.Summary>
            ) : null
          }
        />

        <PaginationBar
          offset={summaryOffset}
          limit={summaryLimit}
          rowCount={summaryRows.length}
          nextOffset={summaryNextOffset}
          loading={summaryLoading}
          note={isPartialPage ? t('network.paginationPartialNote') : undefined}
          onLimitChange={(nextLim) => setSummaryLimit(nextLim)}
          onResetFirst={() => {
            setSummaryOffset(0);
            setSummaryOffsetHistory([]);
          }}
          onPrev={() => {
            const prev = summaryOffsetHistory[summaryOffsetHistory.length - 1] ?? 0;
            setSummaryOffsetHistory((h) => h.slice(0, -1));
            setSummaryOffset(prev);
          }}
          onNext={() => {
            if (summaryNextOffset === undefined) return;
            setSummaryOffsetHistory((h) => [...h, summaryOffset]);
            setSummaryOffset(summaryNextOffset);
          }}
        />
      </div>
    </div>
  );
}
