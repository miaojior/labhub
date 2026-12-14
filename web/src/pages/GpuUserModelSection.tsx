import { useEffect, useId, useMemo, useState } from 'react';
import { Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type * as echarts from 'echarts';
import { apiClient, isAbortError } from '../api/client';
import type { GPUUserRow, ListGPUUsersParams, ServerRow } from '../api/types';
import { PaginationBar } from '../components/PaginationBar';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { TrendChart } from '../components/TrendChart';
import { formatErrorMessage, useI18n } from '../i18n';
import { formatDecimal } from '../utils/bigint';
import { formatServerName, formatUserIdentity } from '../utils/identity';

interface GpuUserModelSectionProps {
  model: string;
  query: ListGPUUsersParams;
  serverMap: Map<string, ServerRow>;
  equivalents: Array<'combined' | 'memory' | 'core' | 'bandwidth'>;
  onDataUpdated?: (date: Date) => void;
}

const USER_CHART_ROW_HEIGHT = 36;
const USER_CHART_GRID = { left: 108, right: 16, top: 44, bottom: 26 };

export function GpuUserModelSection({
  model, query, serverMap, equivalents, onDataUpdated,
}: GpuUserModelSectionProps) {
  const { locale, t } = useI18n();
  const headingId = useId();
  const gpuHourUnit = t('units.gpuHour');
  const [userRows, setUserRows] = useState<GPUUserRow[]>([]);
  const [topRows, setTopRows] = useState<GPUUserRow[]>([]);
  const [userNextOffset, setUserNextOffset] = useState<number>();
  const [userOffset, setUserOffset] = useState(0);
  const [userLimit, setUserLimit] = useState(200);
  const [userLoading, setUserLoading] = useState(true);
  const [userError, setUserError] = useState<unknown>(null);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setUserLoading(true);
    setUserError(null);
    apiClient.listGPUUsers(
      { ...query, gpu_model: model, group_by: 'total', limit: userLimit, offset: userOffset },
      controller.signal,
    ).then((result) => {
      if (controller.signal.aborted) return;
      setUserRows(result.rows);
      if (userOffset === 0) setTopRows(result.rows.slice(0, 10));
      setUserNextOffset(result.next_offset);
      setUserLoading(false);
      onDataUpdated?.(new Date());
    }).catch((error) => {
      if (isAbortError(error) || controller.signal.aborted) return;
      setUserError(error);
      setUserLoading(false);
    });
    return () => controller.abort();
  }, [model, query, userLimit, userOffset, retryTick, onDataUpdated]);

  const userCompareHeight = topRows.length > 0
    ? USER_CHART_GRID.top
      + topRows.length * USER_CHART_ROW_HEIGHT * equivalents.length
      + USER_CHART_GRID.bottom
    : 120;

  const userCompareOption = useMemo<echarts.EChartsOption | null>(() => {
    if (topRows.length === 0) return null;
    const ranked = [...topRows].reverse();
    const multipleServers = new Set(ranked.map((row) => row.server_id)).size > 1;
    const notCollectedText = t('common.notCollected');
    const metrics = {
      combined: {
        name: t('gpu.series.combinedEq'),
        color: '#7567d8',
        value: (row: GPUUserRow) => row.combined_card_hours ?? null,
      },
      memory: {
        name: t('gpu.series.memEq'),
        color: '#395ae3',
        value: (row: GPUUserRow) => row.memory_card_hours ?? null,
      },
      core: {
        name: t('gpu.series.coreEq'),
        color: '#d946ef',
        value: (row: GPUUserRow) => row.core_card_hours ?? null,
      },
      bandwidth: {
        name: t('gpu.series.bwEq'),
        color: '#7c3aed',
        value: (row: GPUUserRow) => row.bandwidth_card_hours ?? null,
      },
    };
    const selectedMetrics = equivalents.map((key) => metrics[key]);

    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (val) =>
          val === null || val === undefined
            ? notCollectedText
            : `${Number(val).toFixed(3)} ${gpuHourUnit}`,
      },
      legend: { show: selectedMetrics.length > 1, top: 0, textStyle: { fontSize: 11 } },
      grid: USER_CHART_GRID,
      xAxis: { type: 'value', name: gpuHourUnit, axisLabel: { fontSize: 11 } },
      yAxis: {
        type: 'category',
        data: ranked.map((r) => {
          const user = formatUserIdentity(r, serverMap, locale);
          return multipleServers && r.username && r.server_id
            ? `${user} · ${formatServerName(r.server_id, serverMap, locale)}`
            : user;
        }),
        axisLabel: { fontSize: 11, width: 96, overflow: 'truncate' },
      },
      series: selectedMetrics.map((metric) => ({
        name: metric.name,
        type: 'bar' as const,
        itemStyle: { color: metric.color },
        data: ranked.map(metric.value),
      })),
    };
  }, [topRows, serverMap, locale, t, gpuHourUnit, equivalents]);

  const userColumns = useMemo<ColumnsType<GPUUserRow>>(
    () => [
      {
        title: t('gpu.col.user'),
        key: 'user',
        fixed: 'left',
        width: 185,
        render: (_, row) => formatUserIdentity(row, serverMap, locale),
      },
      {
        title: t('gpu.col.server'),
        dataIndex: 'server_id',
        key: 'server_id',
        width: 125,
        render: (val: string | null | undefined) => formatServerName(val, serverMap, locale),
      },
      {
        title: t('gpu.col.combinedEq'),
        dataIndex: 'combined_card_hours',
        key: 'combined_card_hours',
        align: 'right',
        width: 145,
        defaultSortOrder: 'descend',
        sorter: (a, b) => (a.combined_card_hours ?? -1) - (b.combined_card_hours ?? -1),
        onCell: () => ({ className: 'tabular-nums icps-emphasis-cell' }),
        render: (val: number | null | undefined) =>
          val === null || val === undefined ? (
            <Tag style={{ marginInlineEnd: 0 }}>{t('common.notCollected')}</Tag>
          ) : (
            formatDecimal(val, 3, gpuHourUnit)
          ),
      },
      {
        title: t('gpu.col.memEq'),
        dataIndex: 'memory_card_hours',
        key: 'memory_card_hours',
        align: 'right',
        width: 135,
        sorter: (a, b) => a.memory_card_hours - b.memory_card_hours,
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: number) => formatDecimal(val, 3, gpuHourUnit),
      },
      {
        title: t('gpu.col.coreEq'),
        dataIndex: 'core_card_hours',
        key: 'core_card_hours',
        align: 'right',
        width: 135,
        sorter: (a, b) => (a.core_card_hours ?? -1) - (b.core_card_hours ?? -1),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: number | null | undefined) =>
          val === null || val === undefined
            ? t('common.notCollected')
            : formatDecimal(val, 3, gpuHourUnit),
      },
      {
        title: t('gpu.col.bwEq'),
        dataIndex: 'bandwidth_card_hours',
        key: 'bandwidth_card_hours',
        align: 'right',
        width: 135,
        sorter: (a, b) => (a.bandwidth_card_hours ?? -1) - (b.bandwidth_card_hours ?? -1),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: number | null | undefined) =>
          val === null || val === undefined
            ? t('common.notCollected')
            : formatDecimal(val, 3, gpuHourUnit),
      },
      {
        title: t('gpu.col.occupiedDuration'),
        dataIndex: 'occupied_card_hours',
        key: 'occupied_card_hours',
        align: 'right',
        width: 160,
        sorter: (a, b) => a.occupied_card_hours - b.occupied_card_hours,
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: number) => (
          <Tooltip title={t('gpu.col.occupiedDurationTip')}>
            <span>{formatDecimal(val, 3, gpuHourUnit)}</span>
          </Tooltip>
        ),
      },
    ],
    [serverMap, locale, t, gpuHourUnit],
  );

  return (
    <section className="icps-panel" aria-labelledby={headingId}>
      <div className="icps-panel-header">
        <h2 className="icps-panel-title" id={headingId}>{model || t('gpu.unknownModel')}</h2>
      </div>

      {userError ? (
        <ErrorAlert
          message={t('gpu.usersErrorTitle')}
          description={formatErrorMessage(userError, t, 'error.loadGpuUsersFailed')}
          onRetry={() => setRetryTick((tick) => tick + 1)}
        />
      ) : null}

      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title">{t('gpu.userCompareTitle')}</h3>
        </div>
      </div>
      <TrendChart
        option={userCompareOption}
        height={userCompareHeight}
        loading={userOffset === 0 && userLoading}
        emptyTitle={t('gpu.userCompareEmpty')}
      />

      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title">{t('gpu.userTableTitle')}</h3>
        </div>
      </div>
      <Table<GPUUserRow>
        rowKey={(row) => JSON.stringify([row.server_id, row.uid, row.username])}
        size="small"
        loading={userLoading}
        columns={userColumns}
        dataSource={userRows}
        pagination={false}
        scroll={{ x: 1050 }}
        locale={{ emptyText: <EmptyState title={t('gpu.userTableEmpty')} /> }}
      />
      <PaginationBar
        offset={userOffset}
        limit={userLimit}
        rowCount={userRows.length}
        nextOffset={userNextOffset}
        loading={userLoading}
        onLimitChange={(limit) => {
          setUserLimit(limit);
          setUserOffset(0);
        }}
        onResetFirst={() => setUserOffset(0)}
        onPrev={() => setUserOffset((offset) => Math.max(0, offset - userLimit))}
        onNext={() => {
          if (userNextOffset !== undefined) setUserOffset(userNextOffset);
        }}
      />
    </section>
  );
}
