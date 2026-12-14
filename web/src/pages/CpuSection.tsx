import { useMemo } from 'react';
import { Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { InfoCircleOutlined } from '@ant-design/icons';
import type { CPUHostRow, CPUUserRow, ServerRow } from '../api/types';
import { MetricProgressBar } from '../components/MetricProgressBar';
import { PaginationBar } from '../components/PaginationBar';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { TrendChart } from '../components/TrendChart';
import { formatErrorMessage, useI18n } from '../i18n';
import {
  compareBigIntStrings,
  formatDecimal,
  formatNsAsCoreHours,
  formatPercent,
} from '../utils/bigint';
import { formatServerName, formatUserIdentity } from '../utils/identity';
import type { SharedFilterState } from '../utils/queryState';
import { trendGrainLabel, trendPointRange } from '../utils/trend';
import {
  buildCpuHostTrendChart,
  buildCpuUserRankChart,
  type CPUUserTableRow,
  type CpuHostSummary,
  type CpuUserSummary,
  type IndependentPaginationState,
} from './computeData';

export interface CpuSummaryCardProps {
  hostSummary: CpuHostSummary;
  userSummary: CpuUserSummary;
  hostLoading: boolean;
  userLoading: boolean;
  hostError: unknown;
  isUserPartialPage: boolean;
  onRefresh: () => void;
}

export function CpuSummaryCard({
  hostSummary,
  userSummary,
  hostLoading,
  userLoading,
  hostError,
  isUserPartialPage,
  onRefresh,
}: CpuSummaryCardProps) {
  const { t } = useI18n();
  const hostErrorText = hostError
    ? formatErrorMessage(hostError, t, 'error.loadCpuHostsFailed')
    : null;

  const userCoreHoursSubtitle = isUserPartialPage
    ? t('cpu.userCoreHoursPartial', { count: userSummary.rowCount })
    : userSummary.totalCoreHours === null
      ? t('cpu.userCoreHoursUnavailable')
      : t('cpu.userCoreHoursBreakdown', {
          user: formatNsAsCoreHours(userSummary.totalUserNs, 2),
          sys: formatNsAsCoreHours(userSummary.totalSysNs, 2),
        });

  return (
    <section
      className="icps-compute-card is-cpu"
      aria-labelledby="cpu-heading"
      data-testid="cpu-summary-card"
    >
      <div className="icps-compute-card-head">
        <div className="icps-compute-card-title-group">
          <div className="icps-compute-card-title-row">
            <span className="icps-resource-dot is-cpu" aria-hidden="true" />
            <h2 id="cpu-heading">{t('cpu.heading')}</h2>
            <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
              {t('cpu.tag')}
            </Tag>
          </div>
          <p className="icps-compute-card-desc">{t('cpu.desc')}</p>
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
          message={t('error.loadCpuHostsFailed')}
          description={hostErrorText}
          onRetry={onRefresh}
        />
      ) : null}

      <div className="icps-compute-hero-box" data-testid="cpu-host-hero">
        <div className="icps-compute-hero-top">
          <span className="icps-compute-hero-label">
            {t('cpu.heroLabel')}
            <Tooltip title={t('cpu.heroTooltip')}>
              <InfoCircleOutlined className="icps-help-icon" />
            </Tooltip>
          </span>
          <span className="icps-compute-hero-scope">{t('cpu.heroScope')}</span>
        </div>

        <div className="icps-compute-hero-main tabular-nums">
          <span className="icps-compute-hero-value">
            {hostLoading ? t('common.loading') : formatPercent(hostSummary.util)}
          </span>
          <div className="icps-compute-inline-stats">
            <span className="icps-compute-stat-item">
              <span className="icps-legend-dot is-idle" aria-hidden="true" />
              <span>idle {formatPercent(hostSummary.idle)}</span>
            </span>
            <span className="icps-compute-stat-item">
              <span className="icps-legend-dot is-iowait" aria-hidden="true" />
              <span>iowait {formatPercent(hostSummary.iowait)}</span>
            </span>
          </div>
        </div>

        <MetricProgressBar percent={hostSummary.util} ariaLabel={t('cpu.heroAria')} />

        <div className="icps-compute-hero-foot">
          <span>{t('cpu.heroFoot')}</span>
        </div>
      </div>

      <div className="icps-compute-submetrics">
        <div className="icps-compute-submetric is-emphasis" data-testid="cpu-user-core-hours-card">
          <div className="icps-compute-sub-top">
            <span className="icps-compute-sub-label">
              {t('cpu.userCoreHoursLabel')}
              <Tooltip title={t('cpu.userCoreHoursTooltip')}>
                <InfoCircleOutlined className="icps-help-icon" />
              </Tooltip>
            </span>
          </div>
          <div className="icps-compute-sub-value tabular-nums">
            {userLoading ? t('common.loading') : formatDecimal(userSummary.totalCoreHours, 3, 'Core·h')}
          </div>
          <div className="icps-compute-sub-note">{userCoreHoursSubtitle}</div>
        </div>

        <div className="icps-compute-submetric">
          <div className="icps-compute-sub-top">
            <span className="icps-compute-sub-label">{t('cpu.hostsCountLabel')}</span>
          </div>
          <div className="icps-compute-sub-value tabular-nums">
            {hostLoading ? t('common.loading') : t('units.serverCount', { count: hostSummary.hostCount })}
          </div>
          <div className="icps-compute-sub-note">{t('cpu.hostsCountNote')}</div>
        </div>

        <div className="icps-compute-submetric is-muted-card">
          <div className="icps-compute-sub-top">
            <span className="icps-compute-sub-label">{t('cpu.logicalCoresLabel')}</span>
            <Tag
              color="default"
              style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 5 }}
            >
              {t('cpu.apiGapTag')}
            </Tag>
          </div>
          <Tooltip title={t('cpu.logicalCoresTooltip')}>
            <div className="icps-compute-sub-value is-muted">{t('cpu.apiNotProvided')}</div>
          </Tooltip>
          <div className="icps-compute-sub-note">{t('cpu.logicalCoresNote')}</div>
        </div>
      </div>
    </section>
  );
}

export interface CpuHostTrendPanelProps {
  hostTrendRows: CPUHostRow[];
  hostTrendTruncated: boolean;
  hostLoading: boolean;
  hostError: unknown;
  filters: SharedFilterState;
  updateFilters: (next: Partial<SharedFilterState>) => void;
  onRefresh: () => void;
}

export function CpuHostTrendPanel({
  hostTrendRows,
  hostTrendTruncated,
  hostLoading,
  hostError,
  filters,
  updateFilters,
  onRefresh,
}: CpuHostTrendPanelProps) {
  const { locale, t } = useI18n();
  const { option, timeline } = useMemo(
    () => buildCpuHostTrendChart(hostTrendRows, locale),
    [hostTrendRows, locale],
  );
  const hostErrorText = hostError
    ? formatErrorMessage(hostError, t, 'error.loadCpuHostsFailed')
    : null;

  return (
    <div className="icps-panel icps-compute-chart-panel" data-testid="cpu-host-trend-panel">
      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title icps-compute-panel-title">
            <span className="icps-resource-dot is-cpu" aria-hidden="true" />
            <span>{t('cpu.hostTrendTitle')}</span>
          </h3>
          <span className="icps-panel-subtitle">
            {t('cpu.hostTrendSubtitle', {
              grain: trendGrainLabel(hostTrendRows, locale),
              truncated: hostTrendTruncated ? t('common.trendTruncatedSuffix') : '',
            })}
          </span>
        </div>
      </div>

      {hostErrorText && hostTrendRows.length === 0 ? (
        <ErrorAlert
          message={t('cpu.hostTrendError')}
          description={hostErrorText}
          onRetry={onRefresh}
        />
      ) : (
        <TrendChart
          option={option}
          loading={hostLoading}
          height={260}
          emptyTitle={t('cpu.hostTrendEmpty')}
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

export interface CpuUserRankPanelProps {
  userRows: CPUUserRow[];
  serverMap: Map<string, ServerRow>;
  userLoading: boolean;
  isUserCleared: boolean;
}

export function CpuUserRankPanel({
  userRows,
  serverMap,
  userLoading,
  isUserCleared,
}: CpuUserRankPanelProps) {
  const { locale, t } = useI18n();
  const rankOption = useMemo(
    () => buildCpuUserRankChart(userRows, serverMap, locale),
    [userRows, serverMap, locale],
  );

  return (
    <div className="icps-panel icps-compute-chart-panel" data-testid="cpu-user-rank-panel">
      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title icps-compute-panel-title">
            <span className="icps-resource-dot is-cpu" aria-hidden="true" />
            <span>{t('cpu.userRankTitle')}</span>
          </h3>
        </div>
      </div>

      <TrendChart
        option={rankOption}
        loading={userLoading}
        height={250}
        emptyTitle={isUserCleared ? t('network.emptyUserClearedTitle') : t('cpu.userRankEmpty')}
        emptyDescription={
          isUserCleared ? t('compute.emptyUserClearedDesc') : t('common.noObservedRecords')
        }
      />
    </div>
  );
}

export interface CpuUserTablePanelProps {
  tableRows: CPUUserTableRow[];
  serverMap: Map<string, ServerRow>;
  userLoading: boolean;
  userError: unknown;
  isUserCleared: boolean;
  pagination: IndependentPaginationState;
  onRefresh: () => void;
}

export function CpuUserTablePanel({
  tableRows,
  serverMap,
  userLoading,
  userError,
  isUserCleared,
  pagination,
  onRefresh,
}: CpuUserTablePanelProps) {
  const { locale, t } = useI18n();
  const userErrorText = userError
    ? formatErrorMessage(userError, t, 'error.loadCpuUsersFailed')
    : null;

  const userColumns = useMemo<ColumnsType<CPUUserTableRow>>(
    () => [
      {
        title: t('cpu.col.user'),
        key: 'user',
        fixed: 'left',
        width: 155,
        ellipsis: { showTitle: true },
        render: (_, row) => formatUserIdentity(row, serverMap, locale),
      },
      {
        title: t('cpu.col.server'),
        dataIndex: 'server_id',
        key: 'server_id',
        width: 96,
        ellipsis: { showTitle: true },
        render: (val: string | null | undefined) => formatServerName(val, serverMap, locale),
      },
      {
        title: t('cpu.col.userCoreHours'),
        dataIndex: 'user_ns',
        key: 'user_ns',
        align: 'right',
        width: 132,
        sorter: (a, b) => compareBigIntStrings(a.user_ns, b.user_ns),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: string) => (
          <Tooltip title={`${val} ns`}>
            <span>{formatNsAsCoreHours(val, 3)}</span>
          </Tooltip>
        ),
      },
      {
        title: t('cpu.col.sysCoreHours'),
        dataIndex: 'system_ns',
        key: 'system_ns',
        align: 'right',
        width: 132,
        sorter: (a, b) => compareBigIntStrings(a.system_ns, b.system_ns),
        onCell: () => ({ className: 'tabular-nums' }),
        render: (val: string) => (
          <Tooltip title={`${val} ns`}>
            <span>{formatNsAsCoreHours(val, 3)}</span>
          </Tooltip>
        ),
      },
      {
        title: t('cpu.col.totalCoreHours'),
        dataIndex: 'core_hours',
        key: 'core_hours',
        align: 'right',
        width: 126,
        defaultSortOrder: 'descend',
        sorter: (a, b) => a.core_hours - b.core_hours,
        onCell: () => ({ className: 'tabular-nums', style: { fontWeight: 600 } }),
        render: (val: number) => formatDecimal(val, 3, 'Core·h'),
      },
    ],
    [serverMap, locale, t],
  );

  return (
    <div className="icps-panel icps-compute-table-panel" data-testid="cpu-user-table-panel">
      <div className="icps-panel-header">
        <div>
          <h3 className="icps-panel-title icps-compute-panel-title">
            <span className="icps-resource-dot is-cpu" aria-hidden="true" />
            <span>{t('cpu.userTableTitle')}</span>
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
          message={t('error.loadCpuUsersFailed')}
          description={userErrorText}
          onRetry={onRefresh}
        />
      ) : null}

      <Table<CPUUserTableRow>
        rowKey="_key"
        size="small"
        loading={userLoading}
        columns={userColumns}
        dataSource={tableRows}
        pagination={false}
        scroll={{ x: 641 }}
        locale={{
          emptyText: (
            <EmptyState
              title={isUserCleared ? t('network.emptyUserClearedTitle') : t('cpu.userTableEmpty')}
              description={
                isUserCleared ? t('compute.emptyUserClearedDesc') : t('cpu.userTableEmptyDesc')
              }
            />
          ),
        }}
      />

      <div data-testid="cpu-pagination">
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
