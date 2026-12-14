import { useCallback, useMemo, useState } from 'react';
import { Grid } from 'antd';
import type { ServerRow } from '../api/types';
import { CoverageBanner } from '../components/CoverageBanner';
import { GlobalFilterBar } from '../components/GlobalFilterBar';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useSharedFilters } from '../hooks/useSharedFilters';
import { useUserCandidates } from '../hooks/useUserCandidates';
import { useI18n } from '../i18n';
import { toApiTimeParams, toApiUserParams } from '../utils/queryState';
import { alignRangeToWholeHours } from '../utils/time';
import {
  mergeComputeCoverage,
  useCpuComputeData,
  useMemoryComputeData,
  type ComputeQueryParams,
} from './computeData';
import {
  CpuHostTrendPanel,
  CpuSummaryCard,
  CpuUserRankPanel,
  CpuUserTablePanel,
} from './CpuSection';
import {
  MemoryHostTrendPanel,
  MemorySummaryCard,
  MemoryUserTablePanel,
  MemoryUserTrendPanel,
} from './MemorySection';

const { useBreakpoint } = Grid;

export interface CpuMemoryPageProps {
  servers: ServerRow[];
  serverMap: Map<string, ServerRow>;
  serversLoading: boolean;
  onDataUpdated?: (date: Date) => void;
}

export function CpuMemoryPage({
  servers,
  serverMap,
  serversLoading,
  onDataUpdated,
}: CpuMemoryPageProps) {
  const { t } = useI18n();
  const screens = useBreakpoint();
  const hasMeasuredBreakpoints = Object.keys(screens).length > 0;
  const isWideCompare = hasMeasuredBreakpoints
    ? Boolean(screens.lg || screens.xl || screens.xxl)
    : true;
  const isWideTables = hasMeasuredBreakpoints
    ? Boolean(screens.xl || screens.xxl)
    : true;

  const { filters, updateFilters } = useSharedFilters();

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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedFilters = useMemo(() => filters, [debouncedSignature]);

  const query = useMemo<ComputeQueryParams>(() => {
    const serverIds = debouncedFilters.servers.length > 0 ? debouncedFilters.servers : undefined;
    const time = toApiTimeParams(debouncedFilters);
    const users = toApiUserParams(debouncedFilters);
    const hostKey = JSON.stringify({ servers: serverIds ?? [], time });
    const userKey = JSON.stringify({ servers: serverIds ?? [], time, users });
    return {
      servers: serverIds,
      time,
      users,
      hostKey,
      userKey,
    };
  }, [debouncedFilters]);

  const [refreshTick, setRefreshTick] = useState(0);
  const onRefresh = useCallback(() => setRefreshTick((tick) => tick + 1), []);

  const { candidates, loading: candidatesLoading, hasMore: candidatesHasMore } = useUserCandidates(
    debouncedFilters.servers,
    query.time,
    true,
    refreshTick,
  );

  const cpu = useCpuComputeData(query, refreshTick, onDataUpdated);
  const memory = useMemoryComputeData(query, refreshTick, onDataUpdated);

  const handleAlignWholeHours = useCallback(() => {
    if (filters.timeMode !== 'custom' || !filters.start || !filters.end) return;
    const aligned = alignRangeToWholeHours(filters.start, filters.end);
    if (aligned) {
      updateFilters({ timeMode: 'custom', start: aligned.start, end: aligned.end });
    }
  }, [filters.timeMode, filters.start, filters.end, updateFilters]);

  const alignAction = filters.timeMode === 'custom' ? handleAlignWholeHours : undefined;

  const mergedCoverage = useMemo(
    () => mergeComputeCoverage(cpu.coverage, memory.coverage),
    [cpu.coverage, memory.coverage],
  );

  const isUserCleared =
    !filters.username.trim() && filters.userMode === 'selected' && filters.uids.length === 0;

  const compareGridClass = isWideCompare
    ? 'icps-compute-dual-grid'
    : 'icps-compute-dual-grid is-single-col';
  const tablesGridClass = isWideTables
    ? 'icps-compute-tables-grid'
    : 'icps-compute-tables-grid is-single-col';

  return (
    <div className="icps-compute-page" data-testid="cpu-memory-page">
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
        onRefresh={onRefresh}
        loading={cpu.loading || memory.loading}
      />

      {mergedCoverage.unified ? (
        <CoverageBanner
          coverage={mergedCoverage.unified}
          onAlignToWholeHours={alignAction}
        />
      ) : null}

      {mergedCoverage.cpuOnly || mergedCoverage.memoryOnly ? (
        <div className="icps-compute-coverage-split">
          {mergedCoverage.cpuOnly ? (
            <CoverageBanner
              coverage={mergedCoverage.cpuOnly}
              onAlignToWholeHours={alignAction}
              extraNote={t('compute.coverageCpuNote')}
            />
          ) : null}
          {mergedCoverage.memoryOnly ? (
            <CoverageBanner
              coverage={mergedCoverage.memoryOnly}
              onAlignToWholeHours={alignAction}
              extraNote={t('compute.coverageMemoryNote')}
            />
          ) : null}
        </div>
      ) : null}

      {/* Band 1: Side-by-side CPU & Memory Key Readings */}
      <div
        className={`icps-compute-summary-grid${isWideCompare ? '' : ' is-single-col'}`}
        data-testid="compute-summary-grid"
        data-columns={isWideCompare ? '2' : '1'}
      >
        <CpuSummaryCard
          hostSummary={cpu.hostSummary}
          userSummary={cpu.userSummary}
          hostLoading={cpu.hostLoading}
          userLoading={cpu.userLoading}
          hostError={cpu.hostError}
          isUserPartialPage={cpu.pagination.isPartialPage}
          onRefresh={onRefresh}
        />
        <MemorySummaryCard
          hostSummary={memory.hostSummary}
          userSummary={memory.userSummary}
          hostLoading={memory.hostLoading}
          userLoading={memory.userLoading}
          hostError={memory.hostError}
          isUserPartialPage={memory.pagination.isPartialPage}
          onRefresh={onRefresh}
        />
      </div>

      {/* Band 2: Side-by-side Host Trends */}
      <section className="icps-compute-band" aria-labelledby="compute-trends-heading">
        <div className="icps-compute-band-head">
          <h2 id="compute-trends-heading" className="icps-compute-band-title">
            {t('compute.band.hostTrendsTitle')}
          </h2>
          <span className="icps-compute-band-sub">{t('compute.band.hostTrendsSub')}</span>
        </div>

        <div
          className={compareGridClass}
          data-testid="compute-host-trends-grid"
          data-columns={isWideCompare ? '2' : '1'}
        >
          <CpuHostTrendPanel
            hostTrendRows={cpu.hostTrendRows}
            hostTrendTruncated={cpu.hostTrendTruncated}
            hostLoading={cpu.hostLoading}
            hostError={cpu.hostError}
            filters={filters}
            updateFilters={updateFilters}
            onRefresh={onRefresh}
          />
          <MemoryHostTrendPanel
            hostTrendRows={memory.hostTrendRows}
            hostTrendTruncated={memory.hostTrendTruncated}
            hostLoading={memory.hostLoading}
            hostError={memory.hostError}
            filters={filters}
            updateFilters={updateFilters}
            onRefresh={onRefresh}
          />
        </div>
      </section>

      {/* Band 3: User Analytics & Independent Paginated Tables */}
      <section className="icps-compute-band" aria-labelledby="compute-users-heading">
        <div className="icps-compute-band-head">
          <h2 id="compute-users-heading" className="icps-compute-band-title">
            {t('compute.band.userStatsTitle')}
          </h2>
          <span className="icps-compute-band-sub">{t('compute.band.userStatsSub')}</span>
        </div>

        <div
          className={compareGridClass}
          data-testid="compute-user-charts-grid"
          data-columns={isWideCompare ? '2' : '1'}
        >
          <CpuUserRankPanel
            userRows={cpu.userRows}
            serverMap={serverMap}
            userLoading={cpu.userLoading}
            isUserCleared={isUserCleared}
          />
          <MemoryUserTrendPanel
            userTrendRows={memory.userTrendRows}
            userTrendTruncated={memory.userTrendTruncated}
            userTrendLoading={memory.userTrendLoading}
            userTrendError={memory.userTrendError}
            isUserCleared={isUserCleared}
            filters={filters}
            updateFilters={updateFilters}
            onRefresh={onRefresh}
          />
        </div>

        <div
          className={tablesGridClass}
          data-testid="compute-user-tables-grid"
          data-columns={isWideTables ? '2' : '1'}
        >
          <CpuUserTablePanel
            tableRows={cpu.tableRows}
            serverMap={serverMap}
            userLoading={cpu.userLoading}
            userError={cpu.userError}
            isUserCleared={isUserCleared}
            pagination={cpu.pagination}
            onRefresh={onRefresh}
          />
          <MemoryUserTablePanel
            tableRows={memory.tableRows}
            hasAnySwap={memory.userSummary.hasAnySwap}
            serverMap={serverMap}
            userLoading={memory.userLoading}
            userError={memory.userError}
            isUserCleared={isUserCleared}
            pagination={memory.pagination}
            onRefresh={onRefresh}
          />
        </div>
      </section>
    </div>
  );
}
