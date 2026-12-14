import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, Button, Grid, Select, Space, Spin, Switch, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined } from '@ant-design/icons';
import { apiClient, isAbortError } from '../api/client';
import type { NotificationRow, ServerRow } from '../api/types';
import { PaginationBar } from '../components/PaginationBar';
import { EmptyState, ErrorAlert } from '../components/StateFeedback';
import { useI18n } from '../i18n';
import {
  formatNotificationComponent,
  formatNotificationMessage,
  formatNotificationSeverity,
  formatNotificationSource,
  formatNotificationsError,
  getNotificationRowKey,
  isNotificationsEndpointUnavailable,
  resolveNotificationServer,
} from '../utils/notifications';
import { formatBeijingDateTime } from '../utils/time';

const { useBreakpoint } = Grid;

export const NOTIFICATIONS_REFRESH_INTERVAL_MS = 60_000;
export const DEFAULT_NOTIFICATIONS_LIMIT = 20;

export interface NotificationsPageProps {
  servers: ServerRow[];
  serverMap: Map<string, ServerRow>;
  serversLoading: boolean;
  onDataUpdated?: (date: Date) => void;
}

function parseInitialServerId(searchParams: URLSearchParams): string | undefined {
  const raw = searchParams.get('server')?.trim();
  if (raw && /^[0-9]+$/.test(raw)) {
    return raw;
  }
  return undefined;
}

export function NotificationsPage({
  servers,
  serverMap,
  serversLoading,
  onDataUpdated,
}: NotificationsPageProps) {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const screens = useBreakpoint();

  const hasMeasuredBreakpoints = Object.keys(screens).length > 0;
  const isWide = hasMeasuredBreakpoints
    ? Boolean(screens.md || screens.lg || screens.xl || screens.xxl)
    : true;

  const selectedServerId = parseInitialServerId(searchParams);

  const [limit, setLimit] = useState(DEFAULT_NOTIFICATIONS_LIMIT);
  const [offset, setOffset] = useState(0);
  const [offsetHistory, setOffsetHistory] = useState<number[]>([]);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [nextOffset, setNextOffset] = useState<number | undefined>(undefined);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const isMountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const onDataUpdatedRef = useRef(onDataUpdated);
  onDataUpdatedRef.current = onDataUpdated;

  const fetchNotifications = useCallback(
    async (options?: { abortPrevious?: boolean }) => {
      const abortPrevious = options?.abortPrevious ?? false;
      if (inFlightRef.current) {
        if (!abortPrevious) {
          return;
        }
        abortRef.current?.abort();
        abortRef.current = null;
        inFlightRef.current = false;
      }

      const controller = new AbortController();
      inFlightRef.current = true;
      abortRef.current = controller;
      setLoading(true);

      try {
        const res = await apiClient.listNotifications(
          {
            server_id: selectedServerId ? [selectedServerId] : undefined,
            limit,
            offset,
          },
          controller.signal,
        );
        if (controller.signal.aborted || !isMountedRef.current) {
          return;
        }
        setRows(Array.isArray(res.rows) ? res.rows : []);
        setNextOffset(typeof res.next_offset === 'number' ? res.next_offset : undefined);
        setHasLoaded(true);
        setError(null);
        const now = new Date();
        setUpdatedAt(now);
        onDataUpdatedRef.current?.(now);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted || !isMountedRef.current) {
          return;
        }
        setError(err);
        if (isNotificationsEndpointUnavailable(err)) {
          setRows([]);
          setNextOffset(undefined);
        }
      } finally {
        if (abortRef.current === controller) {
          inFlightRef.current = false;
          abortRef.current = null;
          if (isMountedRef.current) {
            setLoading(false);
          }
        }
      }
    },
    [selectedServerId, limit, offset],
  );

  // Fetch on mount and whenever filter or pagination changes
  useEffect(() => {
    isMountedRef.current = true;
    void fetchNotifications({ abortPrevious: true });

    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      inFlightRef.current = false;
    };
  }, [fetchNotifications]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // 60-second auto-refresh without overlapping in-flight requests
  useEffect(() => {
    if (!autoRefresh) {
      return;
    }
    const timer = window.setInterval(() => {
      void fetchNotifications({ abortPrevious: false });
    }, NOTIFICATIONS_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, fetchNotifications]);

  const handleServerChange = useCallback(
    (nextServerId: string | undefined) => {
      const nextParams = new URLSearchParams(searchParams);
      if (nextServerId) {
        nextParams.set('server', nextServerId);
      } else {
        nextParams.delete('server');
      }
      setSearchParams(nextParams, { replace: true });
      setOffset(0);
      setOffsetHistory([]);
    },
    [searchParams, setSearchParams],
  );

  const handlePrev = useCallback(() => {
    if (offsetHistory.length > 0) {
      const prev = offsetHistory[offsetHistory.length - 1];
      setOffsetHistory((hist) => hist.slice(0, -1));
      setOffset(prev);
      return;
    }
    setOffset((cur) => Math.max(0, cur - limit));
  }, [limit, offsetHistory]);

  const handleNext = useCallback(() => {
    if (nextOffset === undefined) {
      return;
    }
    setOffsetHistory((hist) => [...hist, offset]);
    setOffset(nextOffset);
  }, [nextOffset, offset]);

  const handleResetFirst = useCallback(() => {
    setOffset(0);
    setOffsetHistory([]);
  }, []);

  const handleLimitChange = useCallback((nextLimit: number) => {
    setLimit(nextLimit);
    setOffset(0);
    setOffsetHistory([]);
  }, []);

  const serverOptions = useMemo(() => {
    const opts = servers.map((s) => ({
      value: s.id,
      label: s.display_name,
    }));
    if (selectedServerId && !servers.some((s) => s.id === selectedServerId)) {
      opts.unshift({
        value: selectedServerId,
        label: t('common.serverFallback', { id: selectedServerId }),
      });
    }
    return opts;
  }, [servers, selectedServerId, t]);

  const columns: ColumnsType<NotificationRow> = useMemo(
    () => [
      {
        title: t('notifications.col.source'),
        dataIndex: 'source',
        key: 'source',
        width: 100,
        render: (val: string) => {
          const src = formatNotificationSource(val, t);
          return (
            <Tag
              color={src.color}
              style={{ marginInlineEnd: 0 }}
              className={src.isUnknown ? 'mono-text' : undefined}
            >
              {src.label}
            </Tag>
          );
        },
      },
      {
        title: t('notifications.col.server'),
        dataIndex: 'display_name',
        key: 'server',
        width: 150,
        render: (_val, row) => {
          const server = resolveNotificationServer(row, serverMap, t);
          if (server.isGlobal) {
            return (
              <Tag color="default" style={{ marginInlineEnd: 0 }}>
                {server.label}
              </Tag>
            );
          }
          return <Typography.Text strong>{server.label}</Typography.Text>;
        },
      },
      {
        title: t('notifications.col.severity'),
        dataIndex: 'severity',
        key: 'severity',
        width: 92,
        render: (val: string) => {
          const sev = formatNotificationSeverity(val, t);
          return (
            <Tag color={sev.color} style={{ marginInlineEnd: 0 }}>
              {sev.label}
            </Tag>
          );
        },
      },
      {
        title: t('notifications.col.component'),
        dataIndex: 'component',
        key: 'component',
        width: 120,
        render: (val: string) => {
          const comp = formatNotificationComponent(val, t);
          return (
            <Tag
              color="default"
              style={{ marginInlineEnd: 0 }}
              className={comp.isUnknown ? 'mono-text' : undefined}
            >
              {comp.label}
            </Tag>
          );
        },
      },
      {
        title: t('notifications.col.content'),
        dataIndex: 'code',
        key: 'code',
        render: (_val, row) => {
          const msg = formatNotificationMessage(row.component, row.code, t);
          return (
            <div className="icps-notif-type-cell">
              <Typography.Text className={msg.isUnknown ? 'mono-text' : undefined}>
                {msg.label}
              </Typography.Text>
              {!msg.isUnknown ? (
                <Typography.Text
                  type="secondary"
                  className="mono-text"
                  style={{ fontSize: 11 }}
                >
                  {msg.rawCode}
                </Typography.Text>
              ) : null}
            </div>
          );
        },
      },
      {
        title: t('notifications.col.firstAt'),
        dataIndex: 'first_at',
        key: 'first_at',
        width: 172,
        render: (val: string) => (
          <Typography.Text type="secondary" className="tabular-nums">
            {formatBeijingDateTime(val)}
          </Typography.Text>
        ),
      },
      {
        title: t('notifications.col.lastAt'),
        dataIndex: 'last_at',
        key: 'last_at',
        width: 172,
        render: (val: string) => (
          <Typography.Text strong className="tabular-nums">
            {formatBeijingDateTime(val)}
          </Typography.Text>
        ),
      },
    ],
    [serverMap, t],
  );

  const errorInfo = error ? formatNotificationsError(error, t) : null;

  return (
    <div className="icps-notifications-page" data-testid="notifications-page">
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={t('notifications.historicalNotice')}
        data-testid="notifications-historical-notice"
      />

      <div className="icps-panel icps-notif-toolbar">
        <div className="icps-notif-toolbar-left">
          <span className="icps-notif-filter-label">{t('notifications.filterServerLabel')}</span>
          <Select
            allowClear
            showSearch
            size="small"
            optionFilterProp="label"
            className="icps-notif-server-select"
            aria-label={t('notifications.filterServerAria')}
            placeholder={t('notifications.filterServerAll')}
            loading={serversLoading}
            value={selectedServerId}
            onChange={(val) => handleServerChange(val)}
            options={serverOptions}
            data-testid="notifications-server-select"
          />
        </div>

        <Space size={10} wrap className="icps-notif-toolbar-right">
          {updatedAt ? (
            <Typography.Text
              type="secondary"
              style={{ fontSize: 12 }}
              className="tabular-nums"
            >
              {t('header.updatedAt', { time: formatBeijingDateTime(updatedAt) })}
            </Typography.Text>
          ) : null}
          <Space size={6}>
            <Switch
              size="small"
              checked={autoRefresh}
              onChange={setAutoRefresh}
              aria-label={t('notifications.autoRefreshAria')}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('notifications.autoRefreshLabel')}
            </Typography.Text>
          </Space>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void fetchNotifications({ abortPrevious: false })}
            data-testid="notifications-refresh-btn"
          >
            {t('common.refresh')}
          </Button>
        </Space>
      </div>

      {errorInfo ? (
        errorInfo.unavailable ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={errorInfo.title}
            description={errorInfo.description}
            data-testid="notifications-api-unavailable"
          />
        ) : (
          <ErrorAlert
            message={errorInfo.title}
            description={errorInfo.description}
            onRetry={() => void fetchNotifications({ abortPrevious: false })}
          />
        )
      ) : null}

      <div className="icps-panel">
        <div className="icps-panel-header">
          <div>
            <h2 className="icps-panel-title">{t('notifications.tableTitle')}</h2>
          </div>
          {loading ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('notifications.refreshing')}
            </Typography.Text>
          ) : (
            <Tag color="default" style={{ marginInlineEnd: 0 }}>
              {t('units.pageRowsCount', { count: rows.length })}
            </Tag>
          )}
        </div>

        {loading && !hasLoaded && !errorInfo ? (
          <div className="icps-notif-loading" data-testid="notifications-page-loading">
            <Spin />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('common.loading')}
            </Typography.Text>
          </div>
        ) : errorInfo?.unavailable ? null : rows.length === 0 && hasLoaded ? (
          <EmptyState
            title={t('notifications.pageEmptyTitle')}
            description={t('notifications.pageEmptyDesc')}
          />
        ) : isWide ? (
          <Table<NotificationRow>
            size="small"
            rowKey={getNotificationRowKey}
            columns={columns}
            dataSource={rows}
            loading={loading}
            pagination={false}
            scroll={{ x: 'max-content' }}
            data-testid="notifications-table"
          />
        ) : (
          <Spin spinning={loading}>
            <div className="icps-notif-mobile-list" data-testid="notifications-mobile-list">
              {rows.map((row) => {
                const source = formatNotificationSource(row.source, t);
                const severity = formatNotificationSeverity(row.severity, t);
                const component = formatNotificationComponent(row.component, t);
                const message = formatNotificationMessage(row.component, row.code, t);
                const server = resolveNotificationServer(row, serverMap, t);

                return (
                  <div
                    key={getNotificationRowKey(row)}
                    className={`icps-notif-item is-${severity.color}`}
                    data-testid="notifications-mobile-item"
                  >
                    <div className="icps-notif-item-head">
                      <Space size={6} wrap>
                        <Tag color={severity.color} style={{ marginInlineEnd: 0 }}>
                          {severity.label}
                        </Tag>
                        <Tag
                          color={source.color}
                          style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}
                          className={source.isUnknown ? 'mono-text' : undefined}
                        >
                          {source.label}
                        </Tag>
                        {server.isGlobal ? (
                          <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
                            {server.label}
                          </Tag>
                        ) : (
                          <Typography.Text strong style={{ fontSize: 13 }}>
                            {server.label}
                          </Typography.Text>
                        )}
                      </Space>
                      <Tag
                        color="default"
                        style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}
                        className={component.isUnknown ? 'mono-text' : undefined}
                      >
                        {component.label}
                      </Tag>
                    </div>

                    <div className="icps-notif-item-msg">
                      <Typography.Text
                        className={message.isUnknown ? 'mono-text' : undefined}
                        style={{ fontSize: 13 }}
                      >
                        {message.label}
                      </Typography.Text>
                      {!message.isUnknown ? (
                        <Typography.Text
                          type="secondary"
                          className="mono-text"
                          style={{ fontSize: 11 }}
                        >
                          {message.rawCode}
                        </Typography.Text>
                      ) : null}
                    </div>

                    <div className="icps-notif-item-times tabular-nums">
                      <Typography.Text strong style={{ fontSize: 11 }}>
                        {t('notifications.mobileLastAt', {
                          time: formatBeijingDateTime(row.last_at),
                        })}
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                        {t('notifications.mobileFirstAt', {
                          time: formatBeijingDateTime(row.first_at),
                        })}
                      </Typography.Text>
                    </div>
                  </div>
                );
              })}
            </div>
          </Spin>
        )}

        {!errorInfo?.unavailable && hasLoaded ? (
          <PaginationBar
            offset={offset}
            limit={limit}
            rowCount={rows.length}
            nextOffset={nextOffset}
            loading={loading}
            limitOptions={[20, 50, 100]}
            onPrev={handlePrev}
            onNext={handleNext}
            onResetFirst={handleResetFirst}
            onLimitChange={handleLimitChange}
          />
        ) : null}
      </div>
    </div>
  );
}
