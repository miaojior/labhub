import { useMemo } from 'react';
import { Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { InfoCircleOutlined } from '@ant-design/icons';
import type { MemoryHostRow, MemoryUserRow, ServerRow } from '../api/types';
import { MetricProgressBar } from '../components/MetricProgressBar';
import { PaginationBar } from '../components/PaginationBar';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { TrendChart } from '../components/TrendChart';
import { formatErrorMessage, useI18n } from '../i18n';
import {
  compareBigIntStrings,
  formatBytesBigInt,
  formatBytesFloat,
  formatDecimal,
  formatExactBytes,
  formatPercent,
} from '../utils/bigint';
import { formatServerName, formatUserIdentity } from '../utils/identity';
import type { SharedFilterState } from '../utils/queryState';
import { trendGrainLabel, trendPointRange } from '../utils/trend';
import {
  buildMemoryHostTrendChart,
  buildMemoryUserTrendChart,
  type IndependentPaginationState,
  type MemoryHostSummary,
  type MemoryUserSummary,
  type MemoryUserTableRow,
} from './computeData';

export interface MemorySummaryCardProps {
  hostSummary: MemoryHostSummary;
  userSummary: MemoryUserSummary;
  hostLoading: boolean;
  userLoading: boolean;
  hostError: unknown;
  isUserPartialPage: boolean;
  onRefresh: () => void;
}

export function MemorySummaryCard({
  hostSummary,
  userSummary,
  hostLoading,
  userLoading,
  hostError,
  isUserPartialPage,
  onRefresh,
}: MemorySummaryCardProps) {
  const { t } = useI18n();
  const hostErrorText = hostError
    ? formatErrorMessage(hostError, t, 'error.loadMemoryHostsFailed')
    : null;

  const userPssSubtitle = isUserPartialPage
    ? t('memory.userPssPartial', { count: userSummary.rowCount })
    : userSummary.userSwapGibHours !== null
      ? t('memory.userPssSwap', { value: formatDecimal(userSummary.userSwapGibHours, 2, 'GiB·h') })
      : t('memory.userPssNote');

  const hostCapacityValue =
    hostSummary.totalAvgUsed !== null
      ? `${formatBytesFloat(hostSummary.totalAvgUsed)} / ${formatBytesFloat(hostSummary.totalAvgCap)}`
      : '—';

  const hostPeakExact = formatExactBytes(hostSummary.maxHostPeak);
  const userPeakExact = formatExactBytes(userSummary.maxUserPeakPss);

  return (
    <section
      className="icps-compute-card is-memory"
      aria-labelledby="memory-heading"
      data-testid="memory-summary-card"
    >
      <div className="icps-compute-card-head">
        <div className="icps-compute-card-title-group">
          <div className="icps-compute-card-title-row">
            <span className="icps-resource-dot is-memory" aria-hidden="true" />
            <h2 id="memory-heading">{t('memory.heading')}</h2>
            <Tag color="geekblue" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
              {t('memory.tag')}
            </Tag>
          </div>
          <p className="icps-compute-card-desc">{t('memory.desc')}</p>
        </div>
        <Tag
          color="default"
          className="tabular-nums"
          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
        >
          {hostLoading ? t('common.loadingShort') : t('units.hostCount', { count: hostSummary.hostCount })}
        </Tag>
      </div>

      {hostErrorText ? (
        <ErrorAlert
          message={t('error.loadMemoryHostsFailed')}
          description={hostErrorText}
          onRetry={onRefresh}
        />
      ) : null}

      <div className="icps-compute-hero-box" data-testid="memory-host-hero">
        <div className="icps-compute-hero-top">
          <span className="icps-compute-hero-label">
            {t('memory.heroLabel')}
            <Tooltip title={t('memory.heroTooltip')}>
              <InfoCircleOutlined className="icps-help-icon" />
            </Tooltip>
          </span>
          <span className="icps-compute-hero-scope">MemTotal − MemAvailable</span>
        </div>

        <div className="icps-compute-hero-main tabular-nums">
          <span className="icps-compute-hero-value">
            {hostLoading ? t('common.loading') : hostCapacityValue}
          </span>
          {!hostLoading && (hostSummary.avgUsedPercent !== null || hostSummary.totalAvgUsed !== null) ? (
            <span
              className={`icps-compute-hero-pct${hostSummary.avgUsedPercent === null ? ' is-missing' : ''}`}
              data-testid="memory-host-avg-percent"
            >
              {formatPercent(hostSummary.avgUsedPercent)}
            </span>
          ) : null}
        </div>

        <MetricProgressBar
          percent={hostSummary.avgUsedPercent}
          variant="memory"
          ariaLabel={t('memory.heroAria')}
        />

        <div className="icps-compute-hero-foot tabular-nums">
          <span>
            {t('memory.heroFoot', { hosts: t('units.hostCount', { count: hostSummary.hostCount }) })}
          </span>
          {hostSummary.totalAvgSwapUsed !== null && hostSummary.totalAvgSwapUsed > 0 ? (
            <span>
              {t('memory.swapAvgUsed', { value: formatBytesFloat(hostSummary.totalAvgSwapUsed) })}
            </span>
          ) : null}
        </div>
      </div>

      <div className="icps-compute-submetrics">
        <div className="icps-compute-submetric">
          <div className="icps-compute-sub-top">
            <span className="icps-compute-sub-label">{t('memory.hostPeakLabel')}</span>
          </div>
          {hostSummary.maxHostPeak !== null && !hostLoading ? (
            <Tooltip title={hostPeakExact}>
              <div className="icps-compute-sub-value tabular-nums">
                {formatBytesBigInt(hostSummary.maxHostPeak)}
              </div>
            </Tooltip>
          ) : (
            <div className="icps-compute-sub-value tabular-nums">
              {hostLoading ? t('common.loading') : formatBytesBigInt(hostSummary.maxHostPeak)}
            </div>
          )}
          <div className="icps-compute-sub-note">{t('memory.hostPeakNote')}</div>
        </div>

        <div className="icps-compute-submetric is-emphasis" data-testid="memory-user-pss-card">
          <div className="icps-compute-sub-top">
            <span className="icps-compute-sub-label">{t('memory.userPssLabel')}</span>
          </div>
          <div className="icps-compute-sub-value tabular-nums">
            {userLoading ? t('common.loading') : formatDecimal(userSummary.userGibHours, 2, 'GiB·h')}
          </div>
          <div className="icps-compute-sub-note">{userPssSubtitle}</div>
        </div>

        <div className="icps-compute-submetric">
          <div className="icps-compute-sub-top">
            <span className="icps-compute-sub-label">{t('memory.userPeakLabel')}</span>
          </div>
          {userSummary.maxUserPeakPss !== null && !userLoading ? (
            <Tooltip title={userPeakExact}>
              <div className="icps-compute-sub-value tabular-nums">
                {formatBytesBigInt(userSummary.maxUserPeakPss)}
              </div>
            </Tooltip>
          ) : (
            <div className="icps-compute-sub-value tabular-nums">
              {userLoading ? t('common.loading') : formatBytesBigInt(userSummary.maxUserPeakPss)}
            </div>
          )}
          <div className="icps-compute-sub-note">{t('memory.userPeakNote')}</div>
        </div>
      </div>
    </section>
  );
}

export interface MemoryHostTrendPanelProps {
  hostTrendRows: MemoryHostRow[];
  hostTrendTruncated: boolean;
  hostLoading: boolean;
  hostError: unknown;
  filters: SharedFilterState;
  updateFilters: (next: Partial<SharedFilterState>) => void;
  onRefresh: () => void;
}

export function MemoryHostTrendPanel({
  hostTrendRows,
  hostTrendTruncated,
  hostLoading,
  hostError,
  filters,
  updateFilters,
  onRefresh,
}: MemoryHostTrendPanelProps) {
  const { locale, t } = useI18n();
  const { option, timeline } = useMemo(
    () => buildMemoryHostTrendChart(hostTrendRows, locale),
    [hostTrendRows, locale],
  );
  const hostErrorText = hostError
    ? formatErrorMessage(hostError, t, 'error.loadMemoryHostsFailed')
    : null;

  return (
    <div className="icps-panel icps-compute-chart-panel" data-testid="memory-host-trend-panel">
      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title icps-compute-panel-title">
            <span className="icps-resource-dot is-memory" aria-hidden="true" />
            <span>{t('memory.hostTrendTitle')}</span>
          </h3>
          <span className="icps-panel-subtitle">
            {t('memory.hostTrendSubtitle', {
              grain: trendGrainLabel(hostTrendRows, locale),
              truncated: hostTrendTruncated ? t('common.trendTruncatedSuffix') : '',
            })}
          </span>
        </div>
      </div>

      {hostErrorText && hostTrendRows.length === 0 ? (
        <ErrorAlert
          message={t('memory.hostTrendError')}
          description={hostErrorText}
          onRetry={onRefresh}
        />
      ) : (
        <TrendChart
          option={option}
          loading={hostLoading}
          height={260}
          emptyTitle={t('memory.hostTrendEmpty')}
          onPointClick={(pt) => {
            const key = timeline[pt.dataIndex];
            const range = key ? trendPointRange(hostTrendRows, key, filters) : null;
            if (range) updateFilters(range);
          }}
        />
      )}
    </div>
  );
}

export interface MemoryUserTrendPanelProps {
  userTrendRows: MemoryUserRow[];
  userTrendTruncated: boolean;
  userTrendLoading: boolean;
  userTrendError: unknown;
  isUserCleared: boolean;
  filters: SharedFilterState;
  updateFilters: (next: Partial<SharedFilterState>) => void;
  onRefresh: () => void;
}

export function MemoryUserTrendPanel({
  userTrendRows,
  userTrendTruncated,
  userTrendLoading,
  userTrendError,
  isUserCleared,
  filters,
  updateFilters,
  onRefresh,
}: MemoryUserTrendPanelProps) {
  const { locale, t } = useI18n();
  const { option, timeline } = useMemo(
    () => buildMemoryUserTrendChart(userTrendRows, locale),
    [userTrendRows, locale],
  );
  const userTrendErrorText = userTrendError
    ? formatErrorMessage(userTrendError, t, 'error.loadMemoryUserTrendFailed')
    : null;

  return (
    <div className="icps-panel icps-compute-chart-panel" data-testid="memory-user-trend-panel">
      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title icps-compute-panel-title">
            <span className="icps-resource-dot is-pss" aria-hidden="true" />
            <span>{t('memory.userTrendTitle')}</span>
          </h3>
          <span className="icps-panel-subtitle">
            {t('memory.userTrendSubtitle', {
              grain: trendGrainLabel(userTrendRows, locale),
              truncated: userTrendTruncated ? t('common.trendTruncatedSuffix') : '',
            })}
          </span>
        </div>
      </div>

      {userTrendErrorText && userTrendRows.length === 0 ? (
        <ErrorAlert
          message={t('error.loadMemoryUserTrendFailed')}
          description={userTrendErrorText}
          onRetry={onRefresh}
        />
      ) : (
        <TrendChart
          option={option}
          loading={userTrendLoading}
          height={250}
          emptyTitle={isUserCleared ? t('network.emptyUserClearedTitle') : t('memory.userTrendEmpty')}
          emptyDescription={
            isUserCleared ? t('compute.emptyUserClearedDesc') : t('common.noObservedRecords')
          }
          onPointClick={(pt) => {
            const key = timeline[pt.dataIndex];
            const range = key ? trendPointRange(userTrendRows, key, filters) : null;
            if (range) updateFilters(range);
          }}
        />
      )}
    </div>
  );
}

export interface MemoryUserTablePanelProps {
  tableRows: MemoryUserTableRow[];
  hasAnySwap: boolean;
  serverMap: Map<string, ServerRow>;
  userLoading: boolean;
  userError: unknown;
  isUserCleared: boolean;
  pagination: IndependentPaginationState;
  onRefresh: () => void;
}

export function MemoryUserTablePanel({
  tableRows,
  hasAnySwap,
  serverMap,
  userLoading,
  userError,
  isUserCleared,
  pagination,
  onRefresh,
}: MemoryUserTablePanelProps) {
  const { locale, t } = useI18n();
  const userErrorText = userError
    ? formatErrorMessage(userError, t, 'error.loadMemoryUsersFailed')
    : null;

  const userColumns = useMemo<ColumnsType<MemoryUserTableRow>>(() => {
    const cols: ColumnsType<MemoryUserTableRow> = [
      {
        title: t('memory.col.user'),
        key: 'user',
        fixed: 'left',
        width: 155,
        ellipsis: { showTitle: true },
        render: (_, row) => formatUserIdentity(row, serverMap, locale),
      },
      {
        title: t('memory.col.server'),
        dataIndex: 'server_id',
        key: 'server_id',
        width: 96,
        ellipsis: { showTitle: true },
        render: (val: string | null | undefined) => formatServerName(val, serverMap, locale),
      },
      {
        title: t('memory.col.pssHours'),
        dataIndex: 'gib_hours',
        key: 'gib_hours',
        align: 'right',
        width: 152,
        defaultSortOrder: 'descend',
        sorter: (a, b) => (a.gib_hours ?? -1) - (b.gib_hours ?? -1),
        onCell: () => ({ className: 'tabular-nums', style: { fontWeight: 600 } }),
        render: (val: number | null | undefined) =>
          val === null || val === undefined ? (
            <Tag style={{ marginInlineEnd: 0 }}>{t('common.notCollected')}</Tag>
          ) : (
            formatDecimal(val, 3, 'GiB·h')
          ),
      },
      {
        title: t('memory.col.pssPeak'),
        dataIndex: 'peak_pss_bytes',
        key: 'peak_pss_bytes',
        align: 'right',
        width: 122,
        sorter: (a, b) => compareBigIntStrings(a.peak_pss_bytes, b.peak_pss_bytes),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: string | null | undefined) =>
          val === null || val === undefined ? (
            t('common.notCollected')
          ) : (
            <Tooltip title={t('memory.col.pssPeakTooltip', { exact: formatExactBytes(val) })}>
              <span>{formatBytesBigInt(val)}</span>
            </Tooltip>
          ),
      },
    ];

    if (hasAnySwap) {
      cols.push(
        {
          title: t('memory.col.swapPssHours'),
          dataIndex: 'swap_gib_hours',
          key: 'swap_gib_hours',
          align: 'right',
          width: 146,
          sorter: (a, b) => (a.swap_gib_hours ?? -1) - (b.swap_gib_hours ?? -1),
          onCell: () => ({ className: 'tabular-nums' }),
          render: (val: number | null | undefined) =>
            val === null || val === undefined ? '—' : formatDecimal(val, 3, 'GiB·h'),
        },
        {
          title: t('memory.col.swapPssPeak'),
          dataIndex: 'peak_swap_pss_bytes',
          key: 'peak_swap_pss_bytes',
          align: 'right',
          width: 124,
          sorter: (a, b) => compareBigIntStrings(a.peak_swap_pss_bytes, b.peak_swap_pss_bytes),
          onCell: () => ({ className: 'tabular-nums' }),
          render: (val: string | null | undefined) =>
            val === null || val === undefined ? (
              '—'
            ) : (
              <Tooltip title={formatExactBytes(val)}>
                <span>{formatBytesBigInt(val)}</span>
              </Tooltip>
            ),
        },
      );
    }

    return cols;
  }, [hasAnySwap, serverMap, locale, t]);

  return (
    <div className="icps-panel icps-compute-table-panel" data-testid="memory-user-table-panel">
      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title icps-compute-panel-title">
            <span className="icps-resource-dot is-pss" aria-hidden="true" />
            <span>{t('memory.userTableTitle')}</span>
          </h3>
        </div>
        <Tag
          color="default"
          className="tabular-nums"
          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
        >
          {userLoading ? t('common.loadingShort') : t('units.pageRowsCount', { count: tableRows.length })}
        </Tag>
      </div>

      {userErrorText ? (
        <ErrorAlert
          message={t('memory.userTableError')}
          description={userErrorText}
          onRetry={onRefresh}
        />
      ) : null}

      <Table<MemoryUserTableRow>
        rowKey="_key"
        size="small"
        loading={userLoading}
        columns={userColumns}
        dataSource={tableRows}
        pagination={false}
        scroll={{ x: hasAnySwap ? 795 : 525 }}
        locale={{
          emptyText: (
            <EmptyState
              title={isUserCleared ? t('network.emptyUserClearedTitle') : t('memory.userTableEmpty')}
              description={
                isUserCleared ? t('compute.emptyUserClearedDesc') : t('memory.userTableEmptyDesc')
              }
            />
          ),
        }}
      />

      <div data-testid="memory-pagination">
        <PaginationBar
          offset={pagination.offset}
          limit={pagination.limit}
          rowCount={tableRows.length}
          nextOffset={pagination.nextOffset}
          loading={userLoading}
          onLimitChange={pagination.setLimit}
          onResetFirst={pagination.resetFirst}
          onPrev={pagination.goPrev}
          onNext={pagination.goNext}
        />
      </div>
    </div>
  );
}
