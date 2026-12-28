import { ApiError } from '../api/client';
import type { NotificationRow, ServerRow } from '../api/types';
import { formatErrorMessage, type MessageKey, type TranslateFn } from '../i18n';

const NOTIFICATION_SOURCE_MAP: Record<
  string,
  { key: MessageKey; color: 'blue' | 'purple' }
> = {
  agent: { key: 'notifications.source.agent', color: 'blue' },
  panel: { key: 'notifications.source.panel', color: 'purple' },
};

const NOTIFICATION_COMPONENT_KEYS: Record<string, MessageKey> = {
  disk: 'notifications.component.disk',
  network: 'notifications.component.network',
  gpu: 'notifications.component.gpu',
  cpu_memory: 'notifications.component.cpu_memory',
  filesystems: 'notifications.component.filesystems',
  accounts: 'notifications.component.accounts',
  archive: 'notifications.component.archive',
  reporting: 'notifications.component.reporting',
};

const NOTIFICATION_CODE_KEYS: Record<string, MessageKey> = {
  inotify_unavailable: 'notifications.code.inotify_unavailable',
  inotify_watch_limit: 'notifications.code.inotify_watch_limit',
  inotify_incomplete: 'notifications.code.inotify_incomplete',
  file_events_lost: 'notifications.code.file_events_lost',
  home_scan_failed: 'notifications.code.home_scan_failed',
  collector_stopped: 'notifications.code.collector_stopped',
  accounts_read_failed: 'notifications.code.accounts_read_failed',
  mounts_read_failed: 'notifications.code.mounts_read_failed',
  archive_failed: 'notifications.code.archive_failed',
  report_failed: 'notifications.code.report_failed',
  batch_dropped: 'notifications.code.batch_dropped',
};

/**
 * Optional component-scoped overrides (`${component}:${code}`) for future notification codes
 * whose meaning differs by component.
 */
const COMPONENT_CODE_OVERRIDE_KEYS: Record<string, MessageKey> = {};

export interface NotificationSourceDisplay {
  label: string;
  rawSource: string;
  isUnknown: boolean;
  color: 'blue' | 'purple' | 'default';
}

export interface NotificationComponentDisplay {
  label: string;
  rawComponent: string;
  isUnknown: boolean;
}

export interface NotificationMessageDisplay {
  label: string;
  rawCode: string;
  isUnknown: boolean;
}

export interface NotificationSeverityDisplay {
  label: string;
  color: 'warning' | 'error' | 'default';
}

export interface NotificationServerDisplay {
  label: string;
  isGlobal: boolean;
}

export function formatNotificationSource(
  source: string,
  t: TranslateFn,
): NotificationSourceDisplay {
  const normalized = (source ?? '').trim();
  const matched = NOTIFICATION_SOURCE_MAP[normalized];
  if (matched) {
    return {
      label: t(matched.key),
      rawSource: normalized,
      isUnknown: false,
      color: matched.color,
    };
  }
  return {
    label: normalized || t('common.unavailable'),
    rawSource: normalized,
    isUnknown: true,
    color: 'default',
  };
}

export function formatNotificationComponent(
  component: string,
  t: TranslateFn,
): NotificationComponentDisplay {
  const normalized = (component ?? '').trim();
  const key = NOTIFICATION_COMPONENT_KEYS[normalized];
  if (key) {
    return {
      label: t(key),
      rawComponent: normalized,
      isUnknown: false,
    };
  }
  return {
    label: normalized || t('common.unavailable'),
    rawComponent: normalized,
    isUnknown: true,
  };
}

export function formatNotificationSeverity(
  severity: string,
  t: TranslateFn,
): NotificationSeverityDisplay {
  const normalized = (severity ?? '').trim().toLowerCase();
  if (normalized === 'error') {
    return { label: t('notifications.severity.error'), color: 'error' };
  }
  if (normalized === 'warning') {
    return { label: t('notifications.severity.warning'), color: 'warning' };
  }
  return {
    label: (severity ?? '').trim() || t('common.unavailable'),
    color: 'default',
  };
}

export function formatNotificationMessage(
  component: string,
  code: string,
  t: TranslateFn,
): NotificationMessageDisplay {
  const normalizedComponent = (component ?? '').trim();
  const normalizedCode = (code ?? '').trim();
  const componentDisplay = formatNotificationComponent(normalizedComponent, t);

  const overrideKey = COMPONENT_CODE_OVERRIDE_KEYS[`${normalizedComponent}:${normalizedCode}`];
  const key = overrideKey ?? NOTIFICATION_CODE_KEYS[normalizedCode];
  if (key) {
    return {
      label: t(key, { component: componentDisplay.label }),
      rawCode: normalizedCode,
      isUnknown: false,
    };
  }

  return {
    label: normalizedCode || t('common.unavailable'),
    rawCode: normalizedCode,
    isUnknown: true,
  };
}

export function resolveNotificationServer(
  row: Pick<NotificationRow, 'server_id' | 'display_name'>,
  serverMap: Map<string, ServerRow>,
  t: TranslateFn,
): NotificationServerDisplay {
  const trimmedName = (row.display_name ?? '').trim();
  if (trimmedName) {
    return { label: trimmedName, isGlobal: false };
  }
  const trimmedId = (row.server_id ?? '').trim();
  if (!trimmedId) {
    return { label: t('notifications.scopeGlobal'), isGlobal: true };
  }
  const matched = serverMap.get(trimmedId)?.display_name?.trim();
  if (matched) {
    return { label: matched, isGlobal: false };
  }
  return { label: t('common.serverFallback', { id: trimmedId }), isGlobal: false };
}

export function getNotificationRowKey(row: NotificationRow): string {
  const id = (row.id ?? '').trim();
  if (id) {
    return id;
  }
  return `${row.source}:${row.server_id ?? 'global'}:${row.component}:${row.code}:${row.occurred_at}`;
}

export function isNotificationsEndpointUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export function formatNotificationsError(
  error: unknown,
  t: TranslateFn,
): { title: string; description?: string; unavailable: boolean } {
  if (isNotificationsEndpointUnavailable(error)) {
    return {
      title: t('notifications.apiUnavailableTitle'),
      description: t('notifications.apiUnavailableDesc'),
      unavailable: true,
    };
  }
  return {
    title: t('error.loadNotificationsFailed'),
    description: formatErrorMessage(error, t, 'error.loadNotificationsFailed'),
    unavailable: false,
  };
}
