import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Grid, Space, Spin, Switch, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { apiClient, isAbortError } from '../api/client';
import type {
  GPUDeviceRow,
  GPUHostRow,
  OverviewServer,
  ServerRow,
  TimePreset,
} from '../api/types';
import { MetricCard } from '../components/MetricCard';
import { OverviewServerCard } from '../components/OverviewServerCard';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { TimePresetPicker } from '../components/TimePresetPicker';
import { formatErrorMessage, useI18n } from '../i18n';
import { formatPercent } from '../utils/bigint';
import { formatBeijingDateTime, presetLabel } from '../utils/time';

const { useBreakpoint } = Grid;

const OVERVIEW_REFRESH_INTERVAL_MS = 60_000;

export interface OverviewPageProps {
  servers: ServerRow[];
  serversLoading: boolean;
  serversError: unknown;
  onReloadServers: () => void;
  onDataUpdated?: (date: Date) => void;
}

interface SummaryDataset<T> {
  preset: TimePreset | null;
  rows: T[];
}

export function OverviewPage({
  servers,
  serversLoading,
  serversError,
  onReloadServers,
  onDataUpdated,
}: OverviewPageProps) {
  const { locale, t } = useI18n();
  const navigate = useNavigate();
  const screens = useBreakpoint();

  const hasMeasuredBreakpoints = Object.keys(screens).length > 0;
  const isWideGpu = hasMeasuredBreakpoints
    ? Boolean(screens.lg || screens.xl || screens.xxl)
    : true;
  const hostColumns: 1 | 2 | 3 = hasMeasuredBreakpoints
    ? screens.lg || screens.xl || screens.xxl
      ? 3
      : screens.md
        ? 2
        : 1
    : 3;
  const isSingleColGpu = !isWideGpu;

  // Top period summary controls (strictly decoupled from /api/v1/overview resource snapshots)
  const [windowPreset, setWindowPreset] = useState<TimePreset>('today');
  const [summaryRefreshTick, setSummaryRefreshTick] = useState(0);
  const [gpuHostsData, setGpuHostsData] = useState<SummaryDataset<GPUHostRow>>({
    preset: null,
    rows: [],
  });
  const [gpuDevicesData, setGpuDevicesData] = useState<SummaryDataset<GPUDeviceRow>>({
    preset: null,
    rows: [],
  });
  const [gpuHostsError, setGpuHostsError] = useState<unknown>(null);
  const [gpuDevicesError, setGpuDevicesError] = useState<unknown>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  // Per-minute cluster resource snapshot (/api/v1/overview)
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [overviewRows, setOverviewRows] = useState<OverviewServer[]>([]);
  const [hasOverviewLoaded, setHasOverviewLoaded] = useState(false);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<unknown>(null);
  const [overviewUpdatedAt, setOverviewUpdatedAt] = useState<Date | null>(null);

  const isMountedRef = useRef(true);
  const overviewInFlightRef = useRef(false);
  const overviewAbortRef = useRef<AbortController | null>(null);
  const onDataUpdatedRef = useRef(onDataUpdated);
  onDataUpdatedRef.current = onDataUpdated;

  const fetchOverview = useCallback(async () => {
    if (overviewInFlightRef.current) {
      return;
    }

    const controller = new AbortController();
    overviewInFlightRef.current = true;
    overviewAbortRef.current = controller;
    setOverviewLoading(true);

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
      setOverviewRows(normalizedRows);
      setHasOverviewLoaded(true);
      setOverviewError(null);
      const now = new Date();
      setOverviewUpdatedAt(now);
      onDataUpdatedRef.current?.(now);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || !isMountedRef.current) {
        return;
      }
      // Keep any previously loaded overviewRows visible so refresh failures preserve stale values.
      setOverviewError(err);
    } finally {
      if (overviewAbortRef.current === controller) {
        overviewInFlightRef.current = false;
        overviewAbortRef.current = null;
        if (isMountedRef.current) {
          setOverviewLoading(false);
        }
      }
    }
  }, []);

  // Initial load & unmount cleanup for /api/v1/overview
  useEffect(() => {
    isMountedRef.current = true;
    void fetchOverview();

    return () => {
      isMountedRef.current = false;
      if (overviewAbortRef.current) {
        overviewAbortRef.current.abort();
        overviewAbortRef.current = null;
      }
      overviewInFlightRef.current = false;
    };
  }, [fetchOverview]);

  // 60-second single-request auto-refresh for /api/v1/overview (never overlaps in-flight requests)
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchOverview();
    }, OVERVIEW_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, fetchOverview]);

  // The GPU summary period is independent of the live resource snapshot.
  useEffect(() => {
    const controller = new AbortController();
    setSummaryLoading(true);
    setGpuHostsError(null);
    setGpuDevicesError(null);

    Promise.allSettled([
      apiClient.listGPUHosts({ preset: windowPreset, group_by: 'total', limit: 1000 }, controller.signal),
      apiClient.listGPUDevices({ preset: windowPreset, group_by: 'total', limit: 1000 }, controller.signal),
    ]).then((results) => {
      if (controller.signal.aborted) return;

      const [gpuHostRes, gpuDevRes] = results;

      if (gpuHostRes.status === 'fulfilled') {
        setGpuHostsData({
          preset: windowPreset,
          rows: Array.isArray(gpuHostRes.value.rows) ? gpuHostRes.value.rows : [],
        });
        setGpuHostsError(null);
      } else if (!isAbortError(gpuHostRes.reason)) {
        setGpuHostsError(gpuHostRes.reason);
      }

      if (gpuDevRes.status === 'fulfilled') {
        setGpuDevicesData({
          preset: windowPreset,
          rows: Array.isArray(gpuDevRes.value.rows) ? gpuDevRes.value.rows : [],
        });
        setGpuDevicesError(null);
      } else if (!isAbortError(gpuDevRes.reason)) {
        setGpuDevicesError(gpuDevRes.reason);
      }

      setSummaryLoading(false);
    });

    return () => controller.abort();
  }, [windowPreset, summaryRefreshTick]);

  const handleManualOverviewRefresh = useCallback(() => {
    void fetchOverview();
  }, [fetchOverview]);

  const handleRetrySummary = useCallback(() => {
    setSummaryRefreshTick((t) => t + 1);
  }, []);

  const handleNavigateResource = useCallback(
    (path: string, serverId: string, gpuId?: string) => {
      const params = new URLSearchParams();
      params.set('server', serverId);
      if (gpuId) {
        params.set('gpu_id', gpuId);
      }
      if (path !== '/disk') {
        params.set('preset', windowPreset);
      }
      navigate(`${path}?${params.toString()}`);
    },
    [navigate, windowPreset],
  );

  const serversErrorText = serversError
    ? formatErrorMessage(serversError, t, 'error.loadServersFailed')
    : null;
  const overviewErrorText = overviewError
    ? formatErrorMessage(overviewError, t, 'error.loadOverviewFailed')
    : null;

  const summaryErrors = useMemo(() => {
    const errs: string[] = [];
    if (gpuDevicesError) {
      errs.push(
        t('overview.gpuDevicesErrorPrefix', {
          error: formatErrorMessage(gpuDevicesError, t, 'error.loadGenericFailed'),
        }),
      );
    }
    if (gpuHostsError) {
      errs.push(
        t('overview.gpuHostsErrorPrefix', {
          error: formatErrorMessage(gpuHostsError, t, 'error.loadGenericFailed'),
        }),
      );
    }
    return errs;
  }, [gpuDevicesError, gpuHostsError, t]);

  const kpi = useMemo(() => {
    let serversAvailable = false;
    let total = 0;
    let online = 0;

    if (hasOverviewLoaded) {
      serversAvailable = true;
      total = overviewRows.length;
      online = overviewRows.filter((s) => s.online).length;
    } else if ((!serversError && !serversLoading) || servers.length > 0) {
      serversAvailable = true;
      total = servers.length;
      online = servers.filter((s) => s.online).length;
    }
    const offline = total - online;

    const currentDevices =
      gpuDevicesData.preset === windowPreset ? gpuDevicesData.rows : null;
    const observedGpus = currentDevices !== null ? currentDevices.length : null;

    const currentHosts = gpuHostsData.preset === windowPreset ? gpuHostsData.rows : null;
    let overallGpuOccPct: number | null = null;
    if (currentHosts !== null) {
      let totalObservedCardHours = 0;
      let totalOccupiedCardHours = 0;
      let hasOcc = false;
      for (const g of currentHosts) {
        totalObservedCardHours += g.observed_card_hours;
        if (g.occupied_card_hours !== null && g.occupied_card_hours !== undefined) {
          totalOccupiedCardHours += g.occupied_card_hours;
          hasOcc = true;
        }
      }
      if (totalObservedCardHours > 0 && hasOcc) {
        overallGpuOccPct = (totalOccupiedCardHours / totalObservedCardHours) * 100;
      }
    }

    return {
      serversAvailable,
      total,
      online,
      offline,
      observedGpus,
      overallGpuOccPct,
    };
  }, [
    hasOverviewLoaded,
    overviewRows,
    servers,
    serversLoading,
    serversError,
    gpuDevicesData,
    gpuHostsData,
    windowPreset,
  ]);

  const windowLabel = presetLabel(windowPreset, locale);
  const gpuDevicesUnavailable = Boolean(gpuDevicesError && kpi.observedGpus === null);
  const gpuHostsUnavailable = Boolean(gpuHostsError && kpi.overallGpuOccPct === null);

  return (
    <div className="icps-overview-page">
      {serversErrorText && !hasOverviewLoaded ? (
        <ErrorAlert
          message={t('overview.serversErrorTitle')}
          description={serversErrorText}
          onRetry={onReloadServers}
        />
      ) : null}

      {serversErrorText && hasOverviewLoaded ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('overview.serversFallbackAlert')}
          description={serversErrorText}
          action={
            <Button size="small" icon={<ReloadOutlined />} onClick={onReloadServers}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : null}

      {summaryErrors.length > 0 ? (
        <ErrorAlert
          message={t('overview.summaryErrorTitle', { window: windowLabel })}
          description={summaryErrors.join(t('overview.listSeparator'))}
          onRetry={handleRetrySummary}
        />
      ) : null}

      {/* Top Cluster & Period Summary Section */}
      <div className="icps-overview-summary-bar">
        <div>
          <h2 className="icps-panel-title">{t('overview.summaryTitle')}</h2>
        </div>

        <TimePresetPicker size="small" value={windowPreset} onChange={setWindowPreset} />
      </div>

      <div className="icps-metric-grid icps-overview-summary-grid">
        <MetricCard
          label={t('overview.kpi.registeredServers')}
          value={kpi.serversAvailable ? t('units.serverCount', { count: kpi.total }) : '—'}
          subtitle={
            kpi.serversAvailable
              ? t('overview.kpi.serversBreakdown', { online: kpi.online, offline: kpi.offline })
              : t('overview.kpi.serversUnavailable')
          }
          loading={!kpi.serversAvailable && (overviewLoading || serversLoading)}
        />
        <div
          className={`icps-overview-gpu-kpi${gpuDevicesUnavailable ? ' is-unavailable' : ''}`}
          data-testid="overview-gpu-summary-devices"
          data-resource-kind="gpu"
        >
          <MetricCard
            label={t('overview.kpi.observedGpus', { window: windowLabel })}
            value={kpi.observedGpus !== null ? t('units.gpuCount', { count: kpi.observedGpus }) : '—'}
            badge="GPU"
            subtitle={gpuDevicesUnavailable ? t('overview.kpi.observedGpusUnavailable') : undefined}
            helpText={t('overview.kpi.observedGpusSubtitle')}
            loading={summaryLoading && kpi.observedGpus === null}
          />
        </div>
        <div
          className={`icps-overview-gpu-kpi${gpuHostsUnavailable ? ' is-unavailable' : ''}`}
          data-testid="overview-gpu-summary-occupancy"
          data-resource-kind="gpu"
        >
          <MetricCard
            label={t('overview.kpi.clusterGpuOcc', { window: windowLabel })}
            value={formatPercent(kpi.overallGpuOccPct)}
            badge="GPU"
            subtitle={gpuHostsUnavailable ? t('overview.kpi.clusterGpuOccUnavailable') : undefined}
            helpText={t('overview.kpi.clusterGpuOccSubtitle')}
            loading={summaryLoading && gpuHostsData.preset !== windowPreset}
          />
        </div>
      </div>

      {/* Per-Minute Cluster Resource Snapshots (/api/v1/overview) */}
      <div className="icps-panel">
        <div className="icps-panel-header">
          <div>
            <h2 className="icps-panel-title">{t('overview.snapshotTitle')}</h2>
          </div>

          <Space wrap align="center">
            {overviewUpdatedAt ? (
              <Typography.Text
                type="secondary"
                className="tabular-nums"
                style={{ fontSize: 12 }}
              >
                {t('overview.snapshotUpdated', { time: formatBeijingDateTime(overviewUpdatedAt) })}
              </Typography.Text>
            ) : null}

            {overviewErrorText && hasOverviewLoaded ? (
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                {t('overview.refreshFailedStaleTag')}
              </Tag>
            ) : null}

            <Space size={6}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('overview.autoRefresh60s')}
              </Typography.Text>
              <Switch size="small" checked={autoRefresh} onChange={setAutoRefresh} />
            </Space>

            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={overviewLoading}
              onClick={handleManualOverviewRefresh}
            >
              {t('common.refreshNow')}
            </Button>
          </Space>
        </div>

        {overviewErrorText ? (
          <ErrorAlert
            message={
              hasOverviewLoaded
                ? t('overview.refreshErrorRetained')
                : t('error.loadOverviewFailed')
            }
            description={
              hasOverviewLoaded && overviewUpdatedAt
                ? t('overview.refreshErrorLastSuccess', {
                    error: overviewErrorText,
                    time: formatBeijingDateTime(overviewUpdatedAt),
                  })
                : overviewErrorText
            }
            onRetry={handleManualOverviewRefresh}
          />
        ) : null}

        {!hasOverviewLoaded && overviewLoading ? (
          <div style={{ textAlign: 'center', padding: '36px 0' }}>
            <Spin tip={t('overview.loadingSnapshot')}>
              <div style={{ height: 40 }} />
            </Spin>
          </div>
        ) : !hasOverviewLoaded && overviewErrorText ? (
          <EmptyState
            title={t('overview.snapshotUnavailableTitle')}
            description={t('overview.snapshotUnavailableDesc')}
          />
        ) : overviewRows.length === 0 ? (
          <EmptyState
            title={t('overview.noServersTitle')}
            description={t('overview.noServersDesc')}
          />
        ) : (
          <div className="icps-overview-server-list">
            {overviewRows.map((server) => (
              <OverviewServerCard
                key={server.server_id}
                server={server}
                hostColumns={hostColumns}
                isSingleColGpu={isSingleColGpu}
                onNavigateResource={handleNavigateResource}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
