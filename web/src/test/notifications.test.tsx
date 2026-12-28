import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AppRoutes } from '../App';
import type { NotificationRow } from '../api/types';
import { LOCALE_STORAGE_KEY } from '../i18n';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <LocationProbe />
    </MemoryRouter>,
  );
}

const SYNTHETIC_SERVERS = [
  {
    id: '17',
    uuid: '17171717-1717-1717-1717-171717171717',
    display_name: 'node-a',
    last_seen: '2026-12-07T03:10:00Z',
    online: true,
  },
  {
    id: '18',
    uuid: '18181818-1818-1818-1818-181818181818',
    display_name: 'node-b',
    last_seen: '2026-12-07T03:09:00Z',
    online: true,
  },
];

const SYNTHETIC_NOTIFICATIONS_PAGE_1: NotificationRow[] = [
  {
    id: '42',
    source: 'agent',
    server_id: '17',
    display_name: 'node-a',
    component: 'disk',
    code: 'inotify_watch_limit',
    severity: 'warning',
    occurred_at: '2026-12-07T03:05:00Z',
  },
  {
    id: '43',
    source: 'panel',
    server_id: null,
    display_name: null,
    component: 'archive',
    code: 'archive_failed',
    severity: 'error',
    occurred_at: '2026-12-07T02:20:00Z',
  },
  {
    id: '44',
    source: 'custom_watcher',
    server_id: '17',
    display_name: 'node-a',
    component: 'custom_sensor',
    code: 'future_alert_code',
    severity: 'warning',
    occurred_at: '2026-12-07T01:30:00Z',
  },
];

const SYNTHETIC_NOTIFICATIONS_PAGE_2: NotificationRow[] = [
  {
    id: '41',
    source: 'agent',
    server_id: '18',
    display_name: 'node-b',
    component: 'reporting',
    code: 'batch_dropped',
    severity: 'warning',
    occurred_at: '2026-12-06T20:15:00Z',
  },
];

function mockMatchMedia(desktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: desktop
        ? query.includes('min-width: 768px') ||
          query.includes('min-width: 992px') ||
          query.includes('min-width: 1200px')
        : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

describe('Panel Notification Center (header bell, drawer, and /notifications page)', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    mockMatchMedia(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    mockMatchMedia(true);
  });

  it('does not fetch notifications until the keyboard-operable bell opens the drawer, fetches latest 8, and navigates to /notifications', async () => {
    const user = userEvent.setup();
    const notificationUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({ rows: SYNTHETIC_SERVERS });
      }
      if (url.startsWith('/api/v1/users')) {
        return jsonResponse({ rows: [] });
      }
      if (url.startsWith('/api/v1/network')) {
        return jsonResponse({ rows: [], coverage: [] });
      }
      if (url.startsWith('/api/v1/notifications')) {
        notificationUrls.push(url);
        return jsonResponse({ rows: SYNTHETIC_NOTIFICATIONS_PAGE_1 });
      }
      return jsonResponse({ rows: [] });
    });

    renderAt('/network');

    await waitFor(() => {
      expect(screen.getByTestId('notifications-bell')).toBeInTheDocument();
    });
    expect(notificationUrls).toHaveLength(0);

    // Open drawer via keyboard (focus + Enter)
    const bell = screen.getByTestId('notifications-bell');
    bell.focus();
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(notificationUrls).toContain('/api/v1/notifications?limit=8&offset=0');
    });

    const drawerBody = await screen.findByTestId('notifications-drawer-body');
    expect(within(drawerBody).getAllByText('node-a')).toHaveLength(2);
    expect(within(drawerBody).getByText('Agent')).toBeInTheDocument();
    expect(within(drawerBody).getByText('面板')).toBeInTheDocument();
    expect(within(drawerBody).getByText('全局')).toBeInTheDocument();
    expect(within(drawerBody).getByText('custom_watcher')).toBeInTheDocument();
    expect(
      within(drawerBody).getByText('目录监听配额用尽，部分目录需要全量校准'),
    ).toBeInTheDocument();
    expect(within(drawerBody).getByText('监控数据归档失败')).toBeInTheDocument();
    expect(within(drawerBody).getByText('future_alert_code')).toBeInTheDocument();
    expect(within(drawerBody).getByText('custom_sensor')).toBeInTheDocument();
    // Beijing time conversion: 2026-12-07T03:05:00Z -> 2026-12-07 11:05:00
    expect(within(drawerBody).getByText(/2026-12-07 11:05:00/)).toBeInTheDocument();
    expect(
      within(drawerBody).getByText(/记录存在代表某个事件曾经发生/),
    ).toBeInTheDocument();

    // Follow link to full notifications page
    await user.click(screen.getByTestId('drawer-view-all-notifications'));

    await waitFor(() => {
      expect(screen.getByTestId('location-probe')).toHaveTextContent('/notifications');
    });
    expect(await screen.findByTestId('notifications-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '通知中心' })).toBeInTheDocument();
  });

  it('displays source, server/global scope, filtering, pagination, and bilingual switching without refetching', async () => {
    const user = userEvent.setup();
    const notificationUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({ rows: SYNTHETIC_SERVERS });
      }
      if (url.startsWith('/api/v1/notifications')) {
        notificationUrls.push(url);
        const parsed = new URL(url, 'http://localhost');
        const serverId = parsed.searchParams.get('server_id');
        const offset = Number(parsed.searchParams.get('offset') ?? '0');

        if (serverId === '17') {
          return jsonResponse({
            rows: SYNTHETIC_NOTIFICATIONS_PAGE_1.filter((r) => r.server_id === '17'),
          });
        }
        if (offset >= 20) {
          return jsonResponse({
            rows: SYNTHETIC_NOTIFICATIONS_PAGE_2,
          });
        }
        return jsonResponse({
          rows: SYNTHETIC_NOTIFICATIONS_PAGE_1,
          next_offset: 20,
        });
      }
      return jsonResponse({ rows: [] });
    });

    renderAt('/notifications');

    const table = await screen.findByTestId('notifications-table');
    expect(within(table).getByRole('columnheader', { name: '来源' })).toBeInTheDocument();
    expect(within(table).getByText('Agent')).toBeInTheDocument();
    expect(within(table).getByText('面板')).toBeInTheDocument();
    expect(within(table).getByText('全局')).toBeInTheDocument();
    expect(within(table).getByText('custom_watcher')).toBeInTheDocument();
    expect(within(table).getByText('目录监听配额用尽，部分目录需要全量校准')).toBeInTheDocument();
    expect(within(table).getByText('监控数据归档失败')).toBeInTheDocument();
    expect(within(table).getByText('future_alert_code')).toBeInTheDocument();
    // Each occurrence shows its latest recorded time: 03:05:00Z -> 11:05:00.
    expect(
      within(table).getByRole('columnheader', { name: '发生时间（北京时间）' }),
    ).toBeInTheDocument();
    expect(within(table).getByText('2026-12-07 11:05:00')).toBeInTheDocument();
    expect(within(table).queryByText('2026-12-07 11:00:00')).not.toBeInTheDocument();
    expect(screen.getByTestId('notifications-historical-notice')).toHaveTextContent(
      '记录存在代表某个事件曾经发生',
    );

    // Pagination: Next -> offset=20 (no next_offset -> Next disabled)
    const paginationBar = screen.getByTestId('pagination-bar');
    const nextBtn = within(paginationBar).getByRole('button', { name: /下一页/ });
    const prevBtn = within(paginationBar).getByRole('button', { name: /上一页/ });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).not.toBeDisabled();

    await user.click(nextBtn);
    await waitFor(() => {
      expect(notificationUrls.some((u) => u.includes('offset=20'))).toBe(true);
    });
    expect(
      await within(screen.getByTestId('notifications-table')).findByText('上报批次被丢弃'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('pagination-bar')).getByRole('button', { name: /下一页/ }),
    ).toBeDisabled();
    expect(
      within(screen.getByTestId('pagination-bar')).getByRole('button', { name: /上一页/ }),
    ).not.toBeDisabled();

    // Prev -> back to offset=0
    await user.click(
      within(screen.getByTestId('pagination-bar')).getByRole('button', { name: /上一页/ }),
    );
    await waitFor(() => {
      expect(
        within(screen.getByTestId('notifications-table')).getByText('监控数据归档失败'),
      ).toBeInTheDocument();
    });

    // Switch language to English before filtering to verify Panel + Global labels in English
    const countBeforeLocaleSwitch = notificationUrls.length;
    await user.click(within(screen.getByTestId('language-switcher')).getByText('English'));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Notification Center' }),
    ).toBeInTheDocument();
    const enTable = screen.getByTestId('notifications-table');
    expect(within(enTable).getByRole('columnheader', { name: 'Source' })).toBeInTheDocument();
    expect(
      within(enTable).getByRole('columnheader', { name: 'Occurred (Beijing Time)' }),
    ).toBeInTheDocument();
    expect(within(enTable).getByText('Panel')).toBeInTheDocument();
    expect(within(enTable).getByText('Global')).toBeInTheDocument();
    expect(within(enTable).getByText('custom_watcher')).toBeInTheDocument();
    expect(
      within(enTable).getByText(
        'Directory watch quota exhausted; some directories require full scan',
      ),
    ).toBeInTheDocument();
    expect(within(enTable).getByText('future_alert_code')).toBeInTheDocument();
    expect(screen.getByTestId('notifications-historical-notice')).toHaveTextContent(
      'event occurred in the past',
    );
    expect(notificationUrls.length).toBe(countBeforeLocaleSwitch);

    // Single-server filter -> server_id=17 (excludes global panel notifications)
    const serverSelect = screen.getByTestId('notifications-server-select');
    const combobox = within(serverSelect).getByRole('combobox');
    await user.click(combobox);
    const optionNodeA = await screen.findByTitle('node-a');
    await user.click(optionNodeA);

    await waitFor(() => {
      expect(
        notificationUrls.some((u) => u.includes('server_id=17') && u.includes('offset=0')),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(within(screen.getByTestId('notifications-table')).queryByText('Global')).not.toBeInTheDocument();
    });
    expect(within(screen.getByTestId('notifications-table')).getByText('future_alert_code')).toBeInTheDocument();
  });

  it('refreshes every 60s without overlapping in-flight requests and supports manual refresh', async () => {
    vi.useFakeTimers();
    let resolveInFlight: ((res: Response) => void) | null = null;
    let callCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(jsonResponse({ rows: SYNTHETIC_SERVERS }));
      }
      if (url.startsWith('/api/v1/notifications')) {
        callCount += 1;
        if (callCount === 2) {
          return new Promise<Response>((resolve) => {
            resolveInFlight = resolve;
          });
        }
        return Promise.resolve(jsonResponse({ rows: SYNTHETIC_NOTIFICATIONS_PAGE_1 }));
      }
      return Promise.resolve(jsonResponse({ rows: [] }));
    });

    renderAt('/notifications');

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(callCount).toBe(1);

    // First 60s tick starts call #2 (stays in flight)
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(callCount).toBe(2);

    // Second 60s tick while #2 is still in flight must NOT overlap
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(callCount).toBe(2);

    // Finish call #2
    await act(async () => {
      resolveInFlight?.(jsonResponse({ rows: SYNTHETIC_NOTIFICATIONS_PAGE_1 }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Manual refresh triggers call #3
    await act(async () => {
      fireEvent.click(screen.getByTestId('notifications-refresh-btn'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(callCount).toBe(3);
  });

  it('handles 404 API unavailable, 500 errors with retry, empty list, and narrow-screen layout', async () => {
    const user = userEvent.setup();
    let mode: '404' | '500' | 'empty' | 'ok' = '404';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({ rows: SYNTHETIC_SERVERS });
      }
      if (url.startsWith('/api/v1/notifications')) {
        if (mode === '404') {
          return jsonResponse({ error: 'not found' }, 404);
        }
        if (mode === '500') {
          return jsonResponse({ error: 'database unavailable' }, 500);
        }
        if (mode === 'empty') {
          return jsonResponse({ rows: [] });
        }
        return jsonResponse({ rows: SYNTHETIC_NOTIFICATIONS_PAGE_1 });
      }
      return jsonResponse({ rows: [] });
    });

    // 1. 404 on full page
    const { unmount } = renderAt('/notifications');
    expect(await screen.findByTestId('notifications-api-unavailable')).toHaveTextContent(
      '通知接口不可用',
    );
    unmount();

    // 2. 500 -> retry -> empty
    mode = '500';
    const second = renderAt('/notifications');
    expect(await screen.findByText(/database unavailable \(HTTP 500\)/)).toBeInTheDocument();

    mode = 'empty';
    await user.click(screen.getByRole('button', { name: /重试/ }));
    expect(await screen.findByText('暂无通知记录')).toBeInTheDocument();
    second.unmount();

    // 3. Drawer 404 handling on older backend
    mode = '404';
    const third = renderAt('/overview');
    await waitFor(() => {
      expect(screen.getByTestId('notifications-bell')).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('notifications-bell'));
    const drawerBody = await screen.findByTestId('notifications-drawer-body');
    expect(await within(drawerBody).findByText('通知接口不可用')).toBeInTheDocument();
    third.unmount();

    // 4. Narrow screen renders mobile cards (including source + global scope) & keeps header bell accessible
    mockMatchMedia(false);
    mode = 'ok';
    renderAt('/notifications');
    const mobileList = await screen.findByTestId('notifications-mobile-list');
    expect(within(mobileList).getAllByTestId('notifications-mobile-item')).toHaveLength(3);
    expect(within(mobileList).getByText('面板')).toBeInTheDocument();
    expect(within(mobileList).getByText('全局')).toBeInTheDocument();
    expect(screen.getByTestId('notifications-bell')).toBeInTheDocument();
  });
});
