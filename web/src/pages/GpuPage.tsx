import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Select, Spin } from 'antd';
import type * as echarts from 'echarts';
import { apiClient, isAbortError } from '../api/client';
import type {
  CoverageSegment,
  GPUDeviceRow,
  GPUHostRow,
  ListGPUDevicesParams,
  ServerRow,
} from '../api/types';
import { CoverageBanner } from '../components/CoverageBanner';
import { GlobalFilterBar } from '../components/GlobalFilterBar';
import { MetricCard } from '../components/MetricCard';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { TrendChart } from '../components/TrendChart';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useSharedFilters } from '../hooks/useSharedFilters';
import { useUserCandidates } from '../hooks/useUserCandidates';
import { formatErrorMessage, useI18n } from '../i18n';
import {
  formatDecimal,
  formatPercent,
} from '../utils/bigint';
import { formatServerName } from '../utils/identity';
import { GpuUserModelSection } from './GpuUserModelSection';
import { toApiTimeParams, toApiUserParams } from '../utils/queryState';
import { alignRangeToWholeHours } from '../utils/time';
import {
  buildTrendTimeline,
  trendGrainLabel,
  trendKey,
  trendLabels,
  trendPointRange,
} from '../utils/trend';

export interface GpuPageProps {
  servers: ServerRow[];
  serverMap: Map<string, ServerRow>;
  serversLoading: boolean;
  onDataUpdated?: (date: Date) => void;
}

function weightedAverage(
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

export function GpuPage({
  servers,
  serverMap,
  serversLoading,
  onDataUpdated,
}: GpuPageProps) {
  const { locale, t } = useI18n();
  const { filters, updateFilters, getParam, setParam } = useSharedFilters();
  const gpuId = getParam('gpu_id');

  const [refreshTick, setRefreshTick] = useState(0);

  const [deviceInventory, setDeviceInventory] = useState<GPUDeviceRow[]>([]);
  const [deviceCoverage, setDeviceCoverage] = useState<CoverageSegment[] | undefined>();
  const [userEquivalents, setUserEquivalents] = useState<Array<'combined' | 'memory' | 'core' | 'bandwidth'>>(['combined']);
  const [deviceLoading, setDeviceLoading] = useState(false);
  const [deviceError, setDeviceError] = useState<unknown>(null);

  // Host trend for GPU utilization
  const [hostTrendRows, setHostTrendRows] = useState<GPUHostRow[]>([]);
  const [hostTrendTruncated, setHostTrendTruncated] = useState(false);
  const [hostTrendLoading, setHostTrendLoading] = useState(false);

  const [loadedInventoryKey, setLoadedInventoryKey] = useState<string>();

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
        gpuId,
      }),
    [filters, gpuId],
  );
  const debouncedSignature = useDebouncedValue(filterSignature, 260);
  const debouncedFilters = useMemo(() => filters, [debouncedSignature]); // eslint-disable-line react-hooks/exhaustive-deps
  const debouncedGpuId = useMemo(() => gpuId, [debouncedSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  const debouncedTimeParams = useMemo(() => toApiTimeParams(debouncedFilters), [debouncedFilters]);
  const deviceQuery = useMemo<ListGPUDevicesParams>(() => ({
    ...debouncedTimeParams,
    server_id: debouncedFilters.servers.length > 0 ? debouncedFilters.servers : undefined,
    gpu_id: debouncedGpuId || undefined,
  }), [debouncedTimeParams, debouncedFilters.servers, debouncedGpuId]);
  const userQuery = useMemo(() => ({
    ...deviceQuery,
    ...toApiUserParams(debouncedFilters),
  }), [deviceQuery, debouncedFilters]);
  const inventoryKey = JSON.stringify([debouncedSignature, refreshTick]);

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

  useEffect(() => {
    const controller = new AbortController();
    setDeviceLoading(true);
    setDeviceError(null);

    async function loadDevices() {
      const params = {
        ...deviceQuery,
        group_by: 'total' as const,
        limit: 1000,
        offset: 0,
      };
      const page = await apiClient.listGPUDevices(params, controller.signal);
      const rows = [...page.rows];

      let next = page.next_offset;
      let offset = params.offset;
      while (next !== undefined && !controller.signal.aborted) {
        if (next <= offset) throw new Error('Invalid GPU device pagination');
        offset = next;
        const more = await apiClient.listGPUDevices({ ...params, offset }, controller.signal);
        rows.push(...more.rows);
        next = more.next_offset;
      }

      if (controller.signal.aborted) return;
      setDeviceInventory(rows);
      setDeviceCoverage(page.coverage);
      setLoadedInventoryKey(inventoryKey);
      setDeviceLoading(false);
      onDataUpdated?.(new Date());
    }

    loadDevices().catch((err) => {
      if (isAbortError(err) || controller.signal.aborted) return;
      setDeviceError(err);
      setDeviceLoading(false);
    });

    return () => controller.abort();
  }, [deviceQuery, inventoryKey, onDataUpdated]);

  // Load GPU host trends for the device section.
  useEffect(() => {
    const controller = new AbortController();
    const serverIds =
      debouncedFilters.servers.length > 0 ? debouncedFilters.servers : undefined;
    setHostTrendLoading(true);

    apiClient
      .listGPUHosts(
        {
          ...debouncedTimeParams,
          server_id: serverIds,
          gpu_id: debouncedGpuId || undefined,
          group_by: 'trend',
          limit: 1000,
          offset: 0,
        },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setHostTrendRows(res.rows);
        setHostTrendTruncated(res.next_offset !== undefined);
        setHostTrendLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setHostTrendLoading(false);
      });

    return () => controller.abort();
  }, [debouncedFilters.servers, debouncedTimeParams, debouncedGpuId, refreshTick]);

  const totalVramGB = useMemo(() => {
    let total: number | null = null;
    for (const { average_memory_used_bytes: used } of deviceInventory) {
      if (typeof used === 'number' && Number.isFinite(used)) total = (total ?? 0) + used;
    }
    return total === null ? null : total / 1e9;
  }, [deviceInventory]);

  // Existing historical cards describe the currently displayed device rows.
  const deviceSummary = useMemo(() => {
    let observed = 0;
    let occupied = 0;
    let idle = 0;
    let hasOccupied = false;
    let hasIdle = false;

    for (const d of deviceInventory) {
      observed += d.observed_card_hours;
      if (d.occupied_card_hours !== null && d.occupied_card_hours !== undefined) {
        occupied += d.occupied_card_hours;
        hasOccupied = true;
      }
      if (d.idle_card_hours !== null && d.idle_card_hours !== undefined) {
        idle += d.idle_card_hours;
        hasIdle = true;
      }
    }

    const occupancyPct = observed > 0 && hasOccupied ? (occupied / observed) * 100 : null;
    const idlePct = observed > 0 && hasIdle ? (idle / observed) * 100 : null;
    const avgGpuUtil = weightedAverage(
      deviceInventory.map((d) => ({
        value: d.gpu_utilization_percent,
        weight: d.observed_card_hours,
      })),
    );
    const avgMemUtil = weightedAverage(
      deviceInventory.map((d) => ({
        value: d.memory_utilization_percent,
        weight: d.observed_card_hours,
      })),
    );
    return {
      observed,
      occupied: hasOccupied ? occupied : null,
      idle: hasIdle ? idle : null,
      occupancyPct,
      idlePct,
      avgGpuUtil,
      avgMemUtil,
    };
  }, [deviceInventory]);

  const gpuHourUnit = t('units.gpuHour');

  const { deviceTrendOption, deviceTimeline } = useMemo(() => {
    if (hostTrendRows.length === 0) {
      return { deviceTrendOption: null as echarts.EChartsOption | null, deviceTimeline: [] as string[] };
    }
    const grouped = new Map<string, GPUHostRow[]>();
    for (const row of hostTrendRows) {
      const key = trendKey(row.bucket_start ?? row.hour);
      if (!key) continue;
      const arr = grouped.get(key) ?? [];
      arr.push(row);
      grouped.set(key, arr);
    }
    const timeline = buildTrendTimeline(Array.from(grouped.keys()), hostTrendRows);
    const unobservedText = t('common.unobserved');

    const bucketAverages = (field:
      | 'occupancy_percent'
      | 'gpu_utilization_percent'
      | 'memory_utilization_percent'
      | 'memory_used_percent'
    ) => timeline.map((key) => weightedAverage(
      (grouped.get(key) ?? []).map((row) => ({ value: row[field], weight: row.observed_card_hours })),
    ));

    const option: echarts.EChartsOption = {
      tooltip: {
        trigger: 'axis',
        valueFormatter: (val) =>
          typeof val === 'number' && Number.isFinite(val) ? `${val.toFixed(1)}%` : unobservedText,
      },
      legend: { type: 'scroll', top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 48, right: 16, top: 42, bottom: 28 },
      xAxis: {
        type: 'category',
        data: trendLabels(timeline, hostTrendRows),
        axisLabel: { fontSize: 11 },
      },
      yAxis: { type: 'value', min: 0, max: 100, name: '%', axisLabel: { fontSize: 11 } },
      series: [
        {
          name: t('gpu.series.occupancy'),
          type: 'line',
          data: bucketAverages('occupancy_percent'),
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#10b981' },
          lineStyle: { width: 2.2 },
        },
        {
          name: t('gpu.series.coreUtil'),
          type: 'line',
          data: bucketAverages('gpu_utilization_percent'),
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#1677ff' },
          lineStyle: { width: 1.8 },
        },
        {
          name: t('gpu.series.memAccessUtil'),
          type: 'line',
          data: bucketAverages('memory_utilization_percent'),
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#f59e0b' },
          lineStyle: { width: 1.5, type: 'dashed' },
        },
        {
          name: t('gpu.series.vramUsedPercent'),
          type: 'line',
          data: bucketAverages('memory_used_percent'),
          connectNulls: false,
          showSymbol: true,
          itemStyle: { color: '#0ea5e9' },
          lineStyle: { width: 1.8 },
        },
      ],
    };

    return { deviceTrendOption: option, deviceTimeline: timeline };
  }, [hostTrendRows, t]);

  const handleAlignWholeHours = useCallback(() => {
    if (filters.timeMode !== 'custom' || !filters.start || !filters.end) return;
    const aligned = alignRangeToWholeHours(filters.start, filters.end);
    if (aligned) {
      updateFilters({ timeMode: 'custom', start: aligned.start, end: aligned.end });
    }
  }, [filters.timeMode, filters.start, filters.end, updateFilters]);

  const gpuSelectOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: Array<{ value: string; label: string }> = [];
    for (const d of deviceInventory) {
      if (seen.has(d.gpu_id)) continue;
      seen.add(d.gpu_id);
      opts.push({
        value: d.gpu_id,
        label: `${formatServerName(d.server_id, serverMap, locale)} · #${d.gpu_id} ${d.name}`,
      });
    }
    if (gpuId && !seen.has(gpuId)) {
      opts.push({ value: gpuId, label: `GPU #${gpuId}` });
    }
    return opts;
  }, [deviceInventory, gpuId, serverMap, locale]);

  const deviceErrorText = deviceError
    ? formatErrorMessage(deviceError, t, 'error.loadGpuDevicesFailed')
    : null;
  const models = useMemo(
    () => [...new Set(deviceInventory.map((row) => row.name))].sort(),
    [deviceInventory],
  );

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
        nonNetworkUserHint
        onRefresh={() => setRefreshTick((tick) => tick + 1)}
        loading={deviceLoading || hostTrendLoading}
        extraFilters={
          <div className="icps-filter-field" style={{ minWidth: 210 }}>
            <span className="icps-filter-label">{t('gpu.deviceFilterLabel')}</span>
            <Select
              allowClear
              showSearch
              placeholder={t('gpu.deviceFilterPlaceholder')}
              aria-label={t('gpu.deviceFilterAria')}
              value={gpuId || undefined}
              onChange={(val) => setParam('gpu_id', val || undefined, true)}
              options={gpuSelectOptions}
            />
          </div>
        }
      />

      <div className="icps-page-sections">
        {[
          {
            key: 'devices',
            children: (
              <>
                <CoverageBanner
                  coverage={deviceCoverage}
                  onAlignToWholeHours={
                    filters.timeMode === 'custom' ? handleAlignWholeHours : undefined
                  }
                />

                {deviceErrorText ? (
                  <ErrorAlert
                    message={t('error.loadGpuDevicesFailed')}
                    description={deviceErrorText}
                    onRetry={() => setRefreshTick((tick) => tick + 1)}
                  />
                ) : null}

                <div className="icps-metric-grid">
                  <MetricCard
                    label={t('gpu.kpi.observedCardHours')}
                    value={formatDecimal(deviceSummary.observed, 2, gpuHourUnit)}
                    loading={deviceLoading}
                  />
                  <MetricCard
                    label={t('gpu.kpi.occupancy')}
                    value={formatPercent(deviceSummary.occupancyPct)}
                    helpText={t('gpu.kpi.occupancyHelp')}
                    loading={deviceLoading}
                  />
                  <MetricCard
                    label={t('gpu.kpi.avgCoreUtil')}
                    value={formatPercent(deviceSummary.avgGpuUtil)}
                    loading={deviceLoading}
                  />
                  <MetricCard
                    label={t('gpu.kpi.avgMemUtil')}
                    value={formatPercent(deviceSummary.avgMemUtil)}
                    loading={deviceLoading}
                  />
                  <MetricCard
                    label={t('gpu.kpi.totalVramUsed')}
                    value={formatDecimal(loadedInventoryKey === inventoryKey ? totalVramGB : null, 2, 'GB')}
                    loading={deviceLoading}
                  />
                </div>

                <div className="icps-panel">
                  <div className="icps-panel-header">
                    <div>
                      <h2 className="icps-panel-title">{t('gpu.deviceTrendTitle')}</h2>
                      <span className="icps-panel-subtitle">
                        {t('gpu.deviceTrendSubtitle', {
                          grain: trendGrainLabel(hostTrendRows, locale),
                          truncated: hostTrendTruncated ? t('common.trendTruncatedSuffix') : '',
                        })}
                      </span>
                    </div>
                  </div>
                  <TrendChart
                    option={deviceTrendOption}
                    loading={hostTrendLoading}
                    emptyTitle={t('gpu.deviceTrendEmpty')}
                    onPointClick={(pt) => {
                      const key = deviceTimeline[pt.dataIndex];
                      const range = key ? trendPointRange(hostTrendRows, key, filters) : null;
                      if (range) updateFilters(range);
                    }}
                  />
                </div>


              </>
            ),
          },
          {
            key: 'users',
            children: (
              <>
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 10 }}
                  message={t('gpu.usersApiNotice')}
                />

                <div className="icps-gpu-equivalent-filter">
                  <span className="icps-filter-label">{t('gpu.userEquivalentFilter')}</span>
                  <Select
                    mode="multiple"
                    aria-label={t('gpu.userEquivalentFilter')}
                    value={userEquivalents}
                    onChange={(values: string[]) => {
                      const valid = values.filter(
                        (value): value is 'combined' | 'memory' | 'core' | 'bandwidth' =>
                          value === 'combined' || value === 'memory' || value === 'core' || value === 'bandwidth',
                      );
                      if (valid.length > 0) setUserEquivalents(valid);
                    }}
                    options={[
                      { value: 'combined', label: t('gpu.col.combinedEq') },
                      { value: 'memory', label: t('gpu.col.memEq') },
                      { value: 'core', label: t('gpu.col.coreEq') },
                      { value: 'bandwidth', label: t('gpu.col.bwEq') },
                    ]}
                    maxTagCount="responsive"
                    style={{ minWidth: 240, maxWidth: '100%' }}
                  />
                </div>

                <CoverageBanner
                  coverage={deviceCoverage}
                  onAlignToWholeHours={
                    filters.timeMode === 'custom' ? handleAlignWholeHours : undefined
                  }
                />

                {deviceErrorText ? (
                  <ErrorAlert
                    message={t('error.loadGpuDevicesFailed')}
                    description={deviceErrorText}
                    onRetry={() => setRefreshTick((tick) => tick + 1)}
                  />
                ) : deviceLoading || loadedInventoryKey !== inventoryKey ? (
                  <Spin />
                ) : models.length === 0 ? (
                  <EmptyState title={t('gpu.deviceTableEmpty')} />
                ) : (
                  models.map((model) => (
                    <GpuUserModelSection
                      key={model}
                      model={model}
                      query={userQuery}
                      serverMap={serverMap}
                      equivalents={userEquivalents}
                      onDataUpdated={onDataUpdated}
                    />
                  ))
                )}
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
