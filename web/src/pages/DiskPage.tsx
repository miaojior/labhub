import { type HTMLAttributes, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Grid, Input, Space, Spin, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type * as echarts from 'echarts';
import { SearchOutlined } from '@ant-design/icons';
import { apiClient, isAbortError } from '../api/client';
import type {
  CoverageSegment,
  DiskCurrentRow,
  OverviewServer,
  ServerRow,
} from '../api/types';
import { CoverageBanner } from '../components/CoverageBanner';
import { GlobalFilterBar } from '../components/GlobalFilterBar';
import { MetricCard } from '../components/MetricCard';
import { MetricProgressBar } from '../components/MetricProgressBar';
import { PaginationBar } from '../components/PaginationBar';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { TrendChart } from '../components/TrendChart';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useSharedFilters } from '../hooks/useSharedFilters';
import { useUserCandidates } from '../hooks/useUserCandidates';
import { formatErrorMessage, type TranslateFn, useI18n } from '../i18n';
import {
  bigIntBytesToUnitNumber,
  compareBigIntStrings,
  formatBytesBigInt,
  formatExactBytes,
  formatPercent,
  parseBigIntOrZero,
  pickByteChartUnit,
} from '../utils/bigint';
import {
  type EvaluatedFilesystemEntry,
  summarizeServerDisk,
} from '../utils/diskSummary';
import { formatServerName, formatUserIdentity } from '../utils/identity';
import { toApiTimeParams, toApiUserParams } from '../utils/queryState';
import { formatBeijingDateTime } from '../utils/time';

const { useBreakpoint } = Grid;

export interface DiskPageProps {
  servers: ServerRow[];
  serverMap: Map<string, ServerRow>;
  serversLoading: boolean;
  onDataUpdated?: (date: Date) => void;
}

interface FilesystemTableRow extends EvaluatedFilesystemEntry {
  rowKey: string;
  serverId: string;
  serverName: string;
}

const DISK_FS_REFRESH_INTERVAL_MS = 60_000;

function formatNullableBytesCell(value: bigint | null, t: TranslateFn) {
  if (value === null) {
    return <Typography.Text type="secondary">{t('common.missing')}</Typography.Text>;
  }
  return (
    <Tooltip title={formatExactBytes(value)}>
      <span>{formatBytesBigInt(value)}</span>
    </Tooltip>
  );
}

function renderFilesystemUsageCell(row: FilesystemTableRow, t: TranslateFn) {
  const usageAria = t('disk.fs.usageAria', {
    server: row.serverName,
    mountpoint: row.fs.mountpoint,
  });

  if (!row.capacityValid) {
    return (
      <div className="icps-disk-fs-usage-cell">
        <div className="icps-disk-fs-usage-top">
          <Tag color="warning" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
            {t('disk.fs.capacityUnavailable')}
          </Tag>
        </div>
        <MetricProgressBar percent={null} ariaLabel={usageAria} />
      </div>
    );
  }

  const pct = row.fs.used_percent;
  const hasPct = pct !== null && pct !== undefined && Number.isFinite(pct);

  return (
    <div className="icps-disk-fs-usage-cell tabular-nums">
      <div className="icps-disk-fs-usage-top">
        <Typography.Text strong={hasPct} type={hasPct ? undefined : 'secondary'}>
          {hasPct ? formatPercent(pct) : t('common.missing')}
        </Typography.Text>
      </div>
      <MetricProgressBar percent={hasPct ? pct : null} ariaLabel={usageAria} />
    </div>
  );
}

function FilesystemMobileCard({ row }: { row: FilesystemTableRow }) {
  const { t } = useI18n();
  const { fs, usedBytes, totalBytes, availableBytes, capacityValid, isDuplicateInSummary } = row;
  const pct = fs.used_percent;
  const hasPct = capacityValid && pct !== null && pct !== undefined && Number.isFinite(pct);

  const exactTip =
    usedBytes !== null || totalBytes !== null || availableBytes !== null
      ? t('disk.fs.mobileExactTip', {
          used: formatExactBytes(usedBytes),
          total: formatExactBytes(totalBytes),
          available: formatExactBytes(availableBytes),
        })
      : undefined;

  return (
    <div
      className="icps-overview-fs-item"
      data-testid={`disk-fs-item-${row.serverId}-${fs.mountpoint}`}
    >
      <div className="icps-overview-fs-top">
        <div className="icps-overview-fs-ident">
          <Typography.Text strong className="mono-text" style={{ fontSize: 12 }}>
            {fs.mountpoint}
          </Typography.Text>
          <Tag style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
            {fs.filesystem_type || t('disk.fs.unknownType')}
          </Tag>
          {isDuplicateInSummary ? (
            <Tooltip title={t('disk.fs.duplicateTooltip')}>
              <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
                {t('disk.fs.duplicateTag')}
              </Tag>
            </Tooltip>
          ) : null}
        </div>
        <Typography.Text type="secondary" className="tabular-nums" style={{ fontSize: 11 }}>
          {t('disk.fs.mobileSampled', { time: formatBeijingDateTime(fs.sampled_at) })}
        </Typography.Text>
      </div>

      <div className="icps-disk-fs-mobile-source">
        <Typography.Text type="secondary" style={{ fontSize: 11 }}>
          {t('disk.fs.mobileSourceLabel')}
        </Typography.Text>
        <Typography.Text type="secondary" className="mono-text" style={{ fontSize: 11 }}>
          {fs.source && fs.source.trim().length > 0 ? fs.source : t('disk.fs.unknownSource')}
        </Typography.Text>
      </div>

      <div className="icps-overview-fs-stats tabular-nums">
        {!capacityValid ? (
          <>
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              {t('disk.fs.capacityUnavailable')}
            </Tag>
            <Typography.Text type="secondary">
              {usedBytes !== null ? formatBytesBigInt(usedBytes) : t('common.missing')} /{' '}
              {totalBytes !== null ? formatBytesBigInt(totalBytes) : t('common.missing')}
            </Typography.Text>
          </>
        ) : (
          <>
            <Tooltip title={exactTip}>
              <span>
                <strong>{formatBytesBigInt(usedBytes)}</strong> / {formatBytesBigInt(totalBytes)}
                <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 11 }}>
                  {t('disk.fs.mobileAvailable', {
                    value: availableBytes !== null ? formatBytesBigInt(availableBytes) : t('common.missing'),
                  })}
                </Typography.Text>
              </span>
            </Tooltip>
            <Typography.Text strong={hasPct} type={hasPct ? undefined : 'secondary'}>
              {hasPct ? formatPercent(pct) : t('common.missing')}
            </Typography.Text>
          </>
        )}
      </div>

      <MetricProgressBar
        percent={hasPct ? pct : null}
        ariaLabel={t('disk.fs.usageAria', {
          server: row.serverName,
          mountpoint: fs.mountpoint,
        })}
      />
    </div>
  );
}

export function DiskPage({
  servers,
  serverMap,
  serversLoading,
  onDataUpdated,
}: DiskPageProps) {
  const { locale, t } = useI18n();
  const screens = useBreakpoint();
  const hasMeasuredBreakpoints = Object.keys(screens).length > 0;
  const isNarrowFs = hasMeasuredBreakpoints
    ? !(screens.md || screens.lg || screens.xl || screens.xxl)
    : false;

  const { filters, updateFilters } = useSharedFilters();

  const [refreshTick, setRefreshTick] = useState(0);
  const [fsSearch, setFsSearch] = useState('');
  const [tableSearch, setTableSearch] = useState('');

  // Filesystems tab (/api/v1/overview)
  const [fsAutoRefresh, setFsAutoRefresh] = useState(true);
  const [fsOverviewRows, setFsOverviewRows] = useState<OverviewServer[]>([]);
  const [hasFsLoaded, setHasFsLoaded] = useState(false);
  const [fsLoading, setFsLoading] = useState(false);
  const [fsError, setFsError] = useState<unknown>(null);
  const [fsUpdatedAt, setFsUpdatedAt] = useState<Date | null>(null);

  const isMountedRef = useRef(true);
  const fsInFlightRef = useRef(false);
  const fsAbortRef = useRef<AbortController | null>(null);
  const onDataUpdatedRef = useRef(onDataUpdated);
  onDataUpdatedRef.current = onDataUpdated;

  // Current snapshots (/api/v1/disk/current)
  const [curRows, setCurRows] = useState<DiskCurrentRow[]>([]);
  const [curCoverage, setCurCoverage] = useState<CoverageSegment[] | undefined>();
  const [curNextOffset, setCurNextOffset] = useState<number | undefined>();
  const [curOffset, setCurOffset] = useState(0);
  const [curOffsetHistory, setCurOffsetHistory] = useState<number[]>([]);
  const [curLimit, setCurLimit] = useState(200);
  const [curLoading, setCurLoading] = useState(false);
  const [curError, setCurError] = useState<unknown>(null);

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
      }),
    [filters],
  );
  const debouncedSignature = useDebouncedValue(filterSignature, 260);
  const debouncedFilters = useMemo(() => filters, [debouncedSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  const debouncedTimeParams = useMemo(() => toApiTimeParams(debouncedFilters), [debouncedFilters]);
  const debouncedUserParams = useMemo(() => toApiUserParams(debouncedFilters), [debouncedFilters]);

  useEffect(() => {
    setCurOffset(0);
    setCurOffsetHistory([]);
  }, [debouncedSignature, curLimit]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchFsOverview = useCallback(async () => {
    if (fsInFlightRef.current) {
      return;
    }

    const controller = new AbortController();
    fsInFlightRef.current = true;
    fsAbortRef.current = controller;
    setFsLoading(true);

    try {
      const res = await apiClient.getOverview(controller.signal);
      if (controller.signal.aborted || !isMountedRef.current) {
        return;
      }
      const normalizedRows = (Array.isArray(res.rows) ? res.rows : []).map((row) => ({
        ...row,
        filesystems: Array.isArray(row.filesystems) ? row.filesystems : [],
        gpus: Array.isArray(row.gpus) ? row.gpus : [],
      }));
      setFsOverviewRows(normalizedRows);
      setHasFsLoaded(true);
      setFsError(null);
      const now = new Date();
      setFsUpdatedAt(now);
      onDataUpdatedRef.current?.(now);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || !isMountedRef.current) {
        return;
      }
      setFsError(err);
    } finally {
      if (fsAbortRef.current === controller) {
        fsInFlightRef.current = false;
        fsAbortRef.current = null;
        if (isMountedRef.current) {
          setFsLoading(false);
        }
      }
    }
  }, []);

  // Load filesystem overview alongside current user snapshots.
  useEffect(() => {
    void fetchFsOverview();

    return () => {
      if (fsAbortRef.current) {
        fsAbortRef.current.abort();
        fsAbortRef.current = null;
      }
      fsInFlightRef.current = false;
    };
  }, [fetchFsOverview]);

  // Refresh filesystem overview every minute without overlapping requests.
  useEffect(() => {
    if (!fsAutoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchFsOverview();
    }, DISK_FS_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [fsAutoRefresh, fetchFsOverview]);

  const handleManualFsRefresh = useCallback(() => {
    void fetchFsOverview();
  }, [fetchFsOverview]);

  // Load user candidates for the user usage section.
  const {
    candidates,
    loading: candidatesLoading,
    hasMore: candidatesHasMore,
  } = useUserCandidates(
    debouncedFilters.servers,
    debouncedTimeParams,
    true,
    refreshTick,
  );

  // Load latest minute home-directory snapshots.
  useEffect(() => {
    const controller = new AbortController();
    const serverIds =
      debouncedFilters.servers.length > 0 ? debouncedFilters.servers : undefined;
    setCurLoading(true);
    setCurError(null);

    apiClient
      .listDiskCurrent(
        {
          ...debouncedUserParams,
          server_id: serverIds,
          limit: curLimit,
          offset: curOffset,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setCurRows(res.rows);
        setCurCoverage(res.coverage);
        setCurNextOffset(res.next_offset);
        setCurLoading(false);
        onDataUpdatedRef.current?.(new Date());
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setCurError(err);
        setCurLoading(false);
      });

    return () => controller.abort();
  }, [
    debouncedFilters.servers,
    debouncedUserParams,
    curLimit,
    curOffset,
    refreshTick,
  ]);

  // Merge servers from /api/v1/servers and /api/v1/overview so server selector still works if /api/v1/servers fails
  const effectiveServers = useMemo<ServerRow[]>(() => {
    if (fsOverviewRows.length === 0) return servers;
    const byId = new Map<string, ServerRow>();
    for (const s of servers) {
      byId.set(s.id, s);
    }
    for (const row of fsOverviewRows) {
      if (!byId.has(row.server_id)) {
        byId.set(row.server_id, {
          id: row.server_id,
          uuid: '',
          display_name: row.display_name,
          last_seen: row.last_seen,
          online: row.online,
        });
      }
    }
    return Array.from(byId.values());
  }, [servers, fsOverviewRows]);

  const visibleFsGroups = useMemo(() => {
    const selectedSet = filters.servers.length > 0 ? new Set(filters.servers) : null;
    const q = fsSearch.trim().toLowerCase();

    return fsOverviewRows
      .filter((server) => (selectedSet ? selectedSet.has(server.server_id) : true))
      .map((server) => {
        const summary = summarizeServerDisk(server);
        const tableRows: FilesystemTableRow[] = summary.entries.map((entry, idx) => ({
          ...entry,
          rowKey: `${server.server_id}:${entry.fs.mountpoint}:${idx}`,
          serverId: server.server_id,
          serverName: server.display_name,
        }));
        const filteredRows = q
          ? tableRows.filter((row) => {
              const text = [
                row.fs.mountpoint,
                row.fs.source ?? '',
                row.fs.filesystem_type ?? '',
                server.display_name,
              ]
                .join(' ')
                .toLowerCase();
              return text.includes(q);
            })
          : tableRows;

        return {
          server,
          summary,
          filteredRows,
        };
      });
  }, [fsOverviewRows, filters.servers, fsSearch]);

  const filesystemColumns = useMemo<ColumnsType<FilesystemTableRow>>(
    () => [
      {
        title: t('disk.fs.col.mountpoint'),
        key: 'mountpoint',
        width: 210,
        render: (_, row) => (
          <div className="icps-disk-fs-mount-cell">
            <Typography.Text strong className="mono-text" style={{ fontSize: 12 }}>
              {row.fs.mountpoint}
            </Typography.Text>
            {row.isDuplicateInSummary ? (
              <Tooltip title={t('disk.fs.duplicateTooltip')}>
                <Tag style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
                  {t('disk.fs.duplicateTag')}
                </Tag>
              </Tooltip>
            ) : null}
          </div>
        ),
      },
      {
        title: t('disk.fs.col.source'),
        key: 'source',
        width: 210,
        render: (_, row) =>
          row.fs.source && row.fs.source.trim().length > 0 ? (
            <span className="mono-text icps-break-anywhere">{row.fs.source}</span>
          ) : (
            <Typography.Text type="secondary">{t('disk.fs.unknownSource')}</Typography.Text>
          ),
      },
      {
        title: t('disk.fs.col.type'),
        key: 'filesystem_type',
        width: 100,
        render: (_, row) => (
          <Tag style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}>
            {row.fs.filesystem_type || t('disk.fs.unknownType')}
          </Tag>
        ),
      },
      {
        title: t('disk.fs.col.used'),
        key: 'used_bytes',
        align: 'right',
        width: 120,
        sorter: (a, b) => compareBigIntStrings(a.fs.used_bytes, b.fs.used_bytes),
        onCell: () => ({ className: 'tabular-nums', style: { fontWeight: 600 } }),
        render: (_, row) => formatNullableBytesCell(row.usedBytes, t),
      },
      {
        title: t('disk.fs.col.total'),
        key: 'total_bytes',
        align: 'right',
        width: 120,
        sorter: (a, b) => compareBigIntStrings(a.fs.total_bytes, b.fs.total_bytes),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (_, row) => formatNullableBytesCell(row.totalBytes, t),
      },
      {
        title: t('disk.fs.col.available'),
        key: 'available_bytes',
        align: 'right',
        width: 120,
        sorter: (a, b) => compareBigIntStrings(a.fs.available_bytes, b.fs.available_bytes),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (_, row) => formatNullableBytesCell(row.availableBytes, t),
      },
      {
        title: t('disk.fs.col.usage'),
        key: 'used_percent',
        width: 145,
        sorter: (a, b) => {
          const va = a.capacityValid && a.fs.used_percent !== null ? a.fs.used_percent : -1;
          const vb = b.capacityValid && b.fs.used_percent !== null ? b.fs.used_percent : -1;
          return va - vb;
        },
        render: (_, row) => renderFilesystemUsageCell(row, t),
      },
      {
        title: t('disk.fs.col.sampledAt'),
        key: 'sampled_at',
        width: 162,
        onCell: () => ({ className: 'tabular-nums' }),
        render: (_, row) => formatBeijingDateTime(row.fs.sampled_at),
      },
    ],
    [t],
  );

  const filteredCurRows = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return curRows;
    return curRows.filter((r) => {
      const text = [
        formatUserIdentity(r, serverMap, locale),
        formatServerName(r.server_id, serverMap, locale),
        r.home_path,
      ]
        .join(' ')
        .toLowerCase();
      return text.includes(q);
    });
  }, [curRows, serverMap, locale, tableSearch]);

  const currentStats = useMemo(() => {
    let totalBytes = 0n;
    let latestTsMs = 0;
    let maxRow: DiskCurrentRow | null = null;
    let maxVal = -1n;

    for (const r of filteredCurRows) {
      const b = parseBigIntOrZero(r.used_bytes);
      totalBytes += b;
      if (b > maxVal) {
        maxVal = b;
        maxRow = r;
      }
      const ms = Date.parse(r.timestamp);
      if (Number.isFinite(ms) && ms > latestTsMs) {
        latestTsMs = ms;
      }
    }

    return {
      totalBytes,
      latestTs: latestTsMs > 0 ? new Date(latestTsMs) : null,
      maxRow,
    };
  }, [filteredCurRows]);

  const curRankOption = useMemo<echarts.EChartsOption | null>(() => {
    if (filteredCurRows.length === 0) return null;
    const sorted = [...filteredCurRows]
      .sort((a, b) => compareBigIntStrings(b.used_bytes, a.used_bytes))
      .slice(0, 12)
      .reverse();

    const { unit, power } = pickByteChartUnit(
      sorted.map((r) => parseBigIntOrZero(r.used_bytes)),
    );

    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (val) => `${Number(val ?? 0).toFixed(2)} ${unit}`,
      },
      grid: { left: 135, right: 20, top: 18, bottom: 26 },
      xAxis: { type: 'value', name: unit, axisLabel: { fontSize: 11 } },
      yAxis: {
        type: 'category',
        data: sorted.map(
          (r) =>
            `${formatUserIdentity(r, serverMap, locale)}${
              r.server_id ? ` · ${formatServerName(r.server_id, serverMap, locale)}` : ''
            }`,
        ),
        axisLabel: { fontSize: 11, width: 122, overflow: 'truncate' },
      },
      series: [
        {
          name: t('disk.users.seriesLatestHome'),
          type: 'bar',
          itemStyle: { color: '#1d4ed8' },
          data: sorted.map((r) => bigIntBytesToUnitNumber(r.used_bytes, power)),
        },
      ],
    };
  }, [filteredCurRows, serverMap, locale, t]);

  const currentColumns = useMemo<ColumnsType<DiskCurrentRow>>(
    () => [
      {
        title: t('disk.users.col.user'),
        key: 'user',
        fixed: 'left',
        width: 185,
        render: (_, row) => formatUserIdentity(row, serverMap, locale),
      },
      {
        title: t('disk.users.col.server'),
        dataIndex: 'server_id',
        key: 'server_id',
        width: 125,
        render: (val: string | null | undefined) => formatServerName(val, serverMap, locale),
      },
      {
        title: t('disk.users.col.homePath'),
        dataIndex: 'home_path',
        key: 'home_path',
        width: 240,
        render: (val: string) => <span className="mono-text">{val || '—'}</span>,
      },
      {
        title: t('disk.users.col.usedBytes'),
        dataIndex: 'used_bytes',
        key: 'used_bytes',
        align: 'right',
        width: 175,
        defaultSortOrder: 'descend',
        sorter: (a, b) => compareBigIntStrings(a.used_bytes, b.used_bytes),
        onCell: () => ({ className: 'tabular-nums', style: { fontWeight: 600 } }),
        render: (val: string) => (
          <Tooltip title={formatExactBytes(val)}>
            <span>{formatBytesBigInt(val)}</span>
          </Tooltip>
        ),
      },
      {
        title: t('disk.users.col.snapshotTime'),
        dataIndex: 'timestamp',
        key: 'timestamp',
        width: 162,
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: string) => formatBeijingDateTime(val),
      },
    ],
    [serverMap, locale, t],
  );

  const isCurPartialPage = curNextOffset !== undefined || curOffset > 0;

  const fsErrorText = fsError ? formatErrorMessage(fsError, t, 'error.loadDiskFsFailed') : null;
  const curErrorText = curError ? formatErrorMessage(curError, t, 'error.loadDiskUsersFailed') : null;

  const fsExtraFilters = (
    <div className="icps-filter-field" style={{ minWidth: 'auto' }}>
      <span className="icps-filter-label">{t('disk.autoRefreshLabel')}</span>
      <div className="icps-disk-fs-refresh-toggle">
        <Switch
          size="small"
          checked={fsAutoRefresh}
          onChange={setFsAutoRefresh}
          aria-label={t('disk.autoRefreshAria')}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('disk.autoRefreshDesc')}
        </Typography.Text>
      </div>
    </div>
  );

  return (
    <div>
      <GlobalFilterBar
        filters={filters}
        onChange={updateFilters}
        servers={effectiveServers}
        serverMap={serverMap}
        serversLoading={serversLoading && effectiveServers.length === 0}
        candidates={candidates}
        candidatesLoading={candidatesLoading}
        candidatesHasMore={candidatesHasMore}
        showUsers
        showTimeRange={false}
        nonNetworkUserHint
        extraFilters={fsExtraFilters}
        onRefresh={() => {
          handleManualFsRefresh();
          setRefreshTick((tick) => tick + 1);
        }}
        loading={fsLoading || curLoading}
      />

      <div className="icps-page-sections">
        {[
          {
            key: 'filesystems',
            children: (
              <div data-testid="disk-filesystems-tab">
                {fsErrorText ? (
                  <ErrorAlert
                    message={hasFsLoaded ? t('disk.fs.errorRetained') : t('disk.fs.errorInitial')}
                    description={
                      hasFsLoaded && fsUpdatedAt
                        ? t('overview.refreshErrorLastSuccess', {
                            error: fsErrorText,
                            time: formatBeijingDateTime(fsUpdatedAt),
                          })
                        : fsErrorText
                    }
                    onRetry={handleManualFsRefresh}
                  />
                ) : null}

                <div className="icps-panel">
                  <div className="icps-panel-header">
                    <h2 className="icps-panel-title">{t('disk.fs.panelTitle')}</h2>

                    <Space wrap align="center">
                      {fsUpdatedAt ? (
                        <Typography.Text
                          type="secondary"
                          className="tabular-nums"
                          style={{ fontSize: 12 }}
                        >
                          {t('overview.snapshotUpdated', { time: formatBeijingDateTime(fsUpdatedAt) })}
                        </Typography.Text>
                      ) : null}

                      {fsErrorText && hasFsLoaded ? (
                        <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                          {t('overview.refreshFailedStaleTag')}
                        </Tag>
                      ) : null}

                      <Input
                        allowClear
                        size="small"
                        className="icps-disk-fs-search"
                        prefix={<SearchOutlined className="icps-search-icon" />}
                        aria-label={t('disk.fs.searchAria')}
                        placeholder={t('disk.fs.searchPlaceholder')}
                        value={fsSearch}
                        onChange={(e) => setFsSearch(e.target.value)}
                      />
                    </Space>
                  </div>

                  {!hasFsLoaded && fsLoading ? (
                    <div style={{ textAlign: 'center', padding: '36px 0' }}>
                      <Spin tip={t('disk.fs.loadingTip')}>
                        <div style={{ height: 40 }} />
                      </Spin>
                    </div>
                  ) : !hasFsLoaded && fsErrorText ? (
                    <EmptyState
                      title={t('disk.fs.unavailableTitle')}
                      description={t('disk.fs.unavailableDesc')}
                    />
                  ) : visibleFsGroups.length === 0 ? (
                    <EmptyState
                      title={
                        filters.servers.length > 0
                          ? t('disk.fs.emptyFilteredTitle')
                          : t('disk.fs.emptyAllTitle')
                      }
                      description={
                        filters.servers.length > 0
                          ? t('disk.fs.emptyFilteredDesc')
                          : t('disk.fs.emptyAllDesc')
                      }
                      action={
                        filters.servers.length > 0 ? (
                          <Button
                            size="small"
                            onClick={() => updateFilters({ servers: [] })}
                          >
                            {t('disk.fs.viewAllServers')}
                          </Button>
                        ) : undefined
                      }
                    />
                  ) : (
                    <div className="icps-disk-fs-server-list">
                      {visibleFsGroups.map(({ server, summary, filteredRows }) => {
                        const hasRetained =
                          server.filesystems_sampled_at !== null ||
                          server.filesystems.length > 0;

                        return (
                          <section
                            key={server.server_id}
                            className={`icps-disk-fs-server-card${server.online ? '' : ' is-offline'}`}
                            data-testid={`disk-fs-server-${server.server_id}`}
                            data-layout={isNarrowFs ? 'cards' : 'table'}
                          >
                            <div className="icps-disk-fs-server-head">
                              <div className="icps-overview-server-identity">
                                <div className="icps-overview-server-title-row">
                                  <h3 className="icps-overview-server-name">
                                    {server.display_name}
                                  </h3>
                                  <Typography.Text
                                    type="secondary"
                                    className="mono-text"
                                    style={{ fontSize: 11 }}
                                  >
                                    ID #{server.server_id}
                                  </Typography.Text>
                                  <span className="icps-status-pill">
                                    <span
                                      className={`icps-dot ${server.online ? 'icps-dot-online' : 'icps-dot-offline'}`}
                                    />
                                    <span className={server.online ? 'icps-status-online' : 'icps-status-offline'}>
                                      {server.online ? t('common.online') : t('common.offline')}
                                    </span>
                                  </span>
                                  {!server.online ? (
                                    <Tag
                                      color={hasRetained ? 'orange' : 'default'}
                                      style={{ marginInlineEnd: 0 }}
                                    >
                                      {hasRetained
                                        ? t('overviewCard.offlineRetainedTag')
                                        : t('overviewCard.offlineNoRetainedTag')}
                                    </Tag>
                                  ) : null}
                                </div>
                                <Typography.Text
                                  type="secondary"
                                  className="tabular-nums"
                                  style={{ fontSize: 12 }}
                                >
                                  {t('overviewCard.lastHeartbeat', {
                                    time: formatBeijingDateTime(server.last_seen),
                                  })}
                                </Typography.Text>
                              </div>

                              <div className="icps-disk-fs-server-meta tabular-nums">
                                {summary.usedPercent !== null ? (
                                  <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                                    {t('disk.fs.summaryUsageTag', {
                                      percent: formatPercent(summary.usedPercent),
                                    })}
                                  </Tag>
                                ) : summary.status === 'all_unavailable' ? (
                                  <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                                    {t('disk.fs.summaryUnavailableTag')}
                                  </Tag>
                                ) : summary.status === 'empty_snapshot' ? (
                                  <Tag style={{ marginInlineEnd: 0 }}>
                                    {t('overviewCard.noCountableMounts')}
                                  </Tag>
                                ) : (
                                  <Tag style={{ marginInlineEnd: 0 }}>
                                    {t('overviewCard.noSnapshot')}
                                  </Tag>
                                )}

                                {summary.hasPartialUnavailable ? (
                                  <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                                    {t('overviewCard.diskPartialUnavailable')}
                                  </Tag>
                                ) : null}

                                {server.filesystems.length > 0 ? (
                                  <Tag style={{ marginInlineEnd: 0 }}>
                                    {t('units.mountCount', { count: server.filesystems.length })}
                                  </Tag>
                                ) : null}

                                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                  {t('overviewCard.snapshotTimeLabel', {
                                    time: summary.sampledAt
                                      ? formatBeijingDateTime(summary.sampledAt)
                                      : t('overviewCard.noSnapshot'),
                                  })}
                                </Typography.Text>
                              </div>
                            </div>

                            {server.filesystems.length === 0 ? (
                              server.filesystems_sampled_at ? (
                                <div className="icps-overview-empty-inline">
                                  {t('disk.fs.emptyEnumerated', {
                                    time: formatBeijingDateTime(server.filesystems_sampled_at),
                                  })}
                                </div>
                              ) : (
                                <div className="icps-overview-empty-inline">
                                  {t('disk.fs.noSnapshotReported')}
                                </div>
                              )
                            ) : filteredRows.length === 0 ? (
                              <div className="icps-overview-empty-inline">
                                {t('disk.fs.noFilterMatch')}
                              </div>
                            ) : isNarrowFs ? (
                              <div className="icps-disk-fs-mobile-list">
                                {filteredRows.map((row) => (
                                  <FilesystemMobileCard key={row.rowKey} row={row} />
                                ))}
                              </div>
                            ) : (
                              <Table<FilesystemTableRow>
                                rowKey="rowKey"
                                size="small"
                                columns={filesystemColumns}
                                dataSource={filteredRows}
                                pagination={false}
                                scroll={{ x: 960 }}
                                onRow={(row) =>
                                  ({
                                    'data-testid': `disk-fs-row-${row.serverId}-${row.fs.mountpoint}`,
                                  }) as HTMLAttributes<HTMLTableRowElement>
                                }
                              />
                            )}
                          </section>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ),
          },
          {
            key: 'current',
            children: (
              <>
                <CoverageBanner
                  coverage={curCoverage}
                  extraNote={t('disk.users.coverageNote')}
                />

                {curErrorText ? (
                  <ErrorAlert
                    message={t('error.loadDiskUsersFailed')}
                    description={curErrorText}
                    onRetry={() => setRefreshTick((tick) => tick + 1)}
                  />
                ) : null}

                <div className="icps-metric-grid">
                  <MetricCard
                    label={t('disk.users.kpiSumLabel')}
                    value={formatBytesBigInt(currentStats.totalBytes)}
                    exactTooltip={formatExactBytes(currentStats.totalBytes)}
                    subtitle={
                      isCurPartialPage
                        ? t('disk.users.kpiSumPartial', { count: filteredCurRows.length })
                        : t('disk.users.kpiSumAll', { count: filteredCurRows.length })
                    }
                    loading={curLoading}
                  />
                  <MetricCard
                    label={t('disk.users.kpiMaxLabel')}
                    value={
                      currentStats.maxRow
                        ? formatBytesBigInt(currentStats.maxRow.used_bytes)
                        : '—'
                    }
                    subtitle={
                      currentStats.maxRow
                        ? `${formatUserIdentity(currentStats.maxRow, serverMap, locale)} · ${currentStats.maxRow.home_path}`
                        : t('disk.users.kpiMaxEmpty')
                    }
                    loading={curLoading}
                  />
                  <MetricCard
                    label={t('disk.users.kpiLatestLabel')}
                    value={
                      currentStats.latestTs
                        ? formatBeijingDateTime(currentStats.latestTs)
                        : '—'
                    }
                    loading={curLoading}
                  />
                </div>

                <div className="icps-panel">
                  <div className="icps-panel-header">
                    <div>
                      <h2 className="icps-panel-title">{t('disk.users.rankTitle')}</h2>
                    </div>
                  </div>
                  <TrendChart
                    option={curRankOption}
                    loading={curLoading}
                    height={280}
                    emptyTitle={t('disk.users.rankEmpty')}
                  />
                </div>

                <div className="icps-panel">
                  <div className="icps-panel-header">
                    <div>
                      <h2 className="icps-panel-title">{t('disk.users.tableTitle')}</h2>
                    </div>
                    <Input
                      allowClear
                      size="small"
                      style={{ width: 240 }}
                      prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                      placeholder={t('disk.users.searchPlaceholder')}
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                    />
                  </div>

                  <Table<DiskCurrentRow>
                    rowKey={(r, idx) => `${r.server_id ?? 's'}-${r.uid ?? 'u'}-${r.home_path}-${idx}`}
                    size="small"
                    loading={curLoading}
                    columns={currentColumns}
                    dataSource={filteredCurRows}
                    pagination={false}
                    scroll={{ x: 960 }}
                    locale={{
                      emptyText: <EmptyState title={t('disk.users.tableEmpty')} />,
                    }}
                    summary={() =>
                      filteredCurRows.length > 0 ? (
                        <Table.Summary fixed>
                          <Table.Summary.Row className="icps-table-summary-row">
                            <Table.Summary.Cell index={0} colSpan={3}>
                              {t(isCurPartialPage ? 'disk.users.summaryPartial' : 'disk.users.summaryAll', {
                                count: filteredCurRows.length,
                              })}
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={3} align="right" className="tabular-nums">
                              <Tooltip title={formatExactBytes(currentStats.totalBytes)}>
                                <span>{formatBytesBigInt(currentStats.totalBytes)}</span>
                              </Tooltip>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={4} colSpan={2} />
                          </Table.Summary.Row>
                        </Table.Summary>
                      ) : null
                    }
                  />

                  <PaginationBar
                    offset={curOffset}
                    limit={curLimit}
                    rowCount={curRows.length}
                    nextOffset={curNextOffset}
                    loading={curLoading}
                    note={isCurPartialPage ? t('disk.users.paginationPartialNote') : undefined}
                    onLimitChange={setCurLimit}
                    onResetFirst={() => {
                      setCurOffset(0);
                      setCurOffsetHistory([]);
                    }}
                    onPrev={() => {
                      const prev = curOffsetHistory[curOffsetHistory.length - 1] ?? 0;
                      setCurOffsetHistory((h) => h.slice(0, -1));
                      setCurOffset(prev);
                    }}
                    onNext={() => {
                      if (curNextOffset === undefined) return;
                      setCurOffsetHistory((h) => [...h, curOffset]);
                      setCurOffset(curNextOffset);
                    }}
                  />
                </div>
              </>
            ),
          },
        ].map(({ key, children }) => (
          <section key={key}>{children}</section>
        ))}
      </div>
    </div>
  );
}
