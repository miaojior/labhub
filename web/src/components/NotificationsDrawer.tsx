import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, Drawer, Grid, Space, Spin, Tag, Typography } from 'antd';
import { ReloadOutlined, RightOutlined } from '@ant-design/icons';
import { apiClient, isAbortError } from '../api/client';
import type { NotificationRow, ServerRow } from '../api/types';
import { EmptyState, ErrorAlert } from './StateFeedback';
import { useI18n } from '../i18n';
import {
  formatNotificationComponent,
  formatNotificationMessage,
  formatNotificationSeverity,
  formatNotificationSource,
  formatNotificationsError,
  getNotificationRowKey,
  resolveNotificationServer,
} from '../utils/notifications';
import { formatBeijingDateTime } from '../utils/time';

const { useBreakpoint } = Grid;

export const RECENT_NOTIFICATIONS_LIMIT = 8;

export interface NotificationsDrawerProps {
  open: boolean;
  onClose: () => void;
  serverMap: Map<string, ServerRow>;
}

export function NotificationsDrawer({
  open,
  onClose,
  serverMap,
}: NotificationsDrawerProps) {
  const { t } = useI18n();
  const screens = useBreakpoint();
  const isWide = screens.sm ?? true;

  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const isOpenRef = useRef(open);
  isOpenRef.current = open;

  const fetchRecentNotifications = useCallback(async () => {
    if (inFlightRef.current) {
      return;
    }

    const controller = new AbortController();
    inFlightRef.current = true;
    abortRef.current = controller;
    setLoading(true);

    try {
      const res = await apiClient.listNotifications(
        { limit: RECENT_NOTIFICATIONS_LIMIT, offset: 0 },
        controller.signal,
      );
      if (controller.signal.aborted || !isOpenRef.current) {
        return;
      }
      setRows(Array.isArray(res.rows) ? res.rows.slice(0, RECENT_NOTIFICATIONS_LIMIT) : []);
      setHasLoaded(true);
      setError(null);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || !isOpenRef.current) {
        return;
      }
      setError(err);
    } finally {
      if (abortRef.current === controller) {
        inFlightRef.current = false;
        abortRef.current = null;
        if (isOpenRef.current) {
          setLoading(false);
        }
      }
    }
  }, []);

  // Only fetch when the drawer is opened; abort any in-flight request when closed or unmounted.
  useEffect(() => {
    if (!open) {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      inFlightRef.current = false;
      setLoading(false);
      return;
    }

    void fetchRecentNotifications();

    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      inFlightRef.current = false;
    };
  }, [open, fetchRecentNotifications]);

  const errorInfo = error ? formatNotificationsError(error, t) : null;

  return (
    <Drawer
      id="icps-notifications-drawer"
      placement="right"
      open={open}
      onClose={onClose}
      width={isWide ? 440 : '100%'}
      destroyOnClose={false}
      title={
        <Space size={8} wrap>
          <span>{t('notifications.drawerTitle')}</span>
          {hasLoaded && !error && rows.length > 0 ? (
            <Tag color="default" style={{ marginInlineEnd: 0, fontWeight: 400 }}>
              {t('notifications.drawerSubtitle', { count: rows.length })}
            </Tag>
          ) : null}
        </Space>
      }
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={loading}
          aria-label={t('common.refresh')}
          onClick={() => void fetchRecentNotifications()}
        >
          {t('common.refresh')}
        </Button>
      }
      footer={
        <div className="icps-notif-drawer-footer">
          <Link
            to="/notifications"
            onClick={onClose}
            className="icps-notif-view-all-link"
            data-testid="drawer-view-all-notifications"
          >
            <span>{t('notifications.viewAll')}</span>
            <RightOutlined style={{ fontSize: 11 }} />
          </Link>
        </div>
      }
    >
      <div className="icps-notif-drawer-body" data-testid="notifications-drawer-body">
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('notifications.historicalNoticeShort')}
        />

        {errorInfo ? (
          errorInfo.unavailable ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={errorInfo.title}
              description={errorInfo.description}
            />
          ) : (
            <ErrorAlert
              message={errorInfo.title}
              description={errorInfo.description}
              onRetry={() => void fetchRecentNotifications()}
            />
          )
        ) : null}

        {loading && !hasLoaded && !errorInfo ? (
          <div className="icps-notif-loading" data-testid="notifications-drawer-loading">
            <Spin />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('common.loading')}
            </Typography.Text>
          </div>
        ) : !errorInfo && hasLoaded && rows.length === 0 ? (
          <EmptyState
            title={t('notifications.drawerEmptyTitle')}
            description={t('notifications.drawerEmptyDesc')}
          />
        ) : rows.length > 0 ? (
          <Spin spinning={loading}>
            <div className="icps-notif-list" data-testid="notifications-drawer-list">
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
                    data-testid="notifications-drawer-item"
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
                      <Typography.Text type="secondary" style={{ fontSize: 11 }}>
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
        ) : null}
      </div>
    </Drawer>
  );
}
