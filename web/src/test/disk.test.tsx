import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { AppRoutes } from '../App';
import type { OverviewResponse } from '../api/types';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderAt(path: string) {
  return render(
    <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

const DISK_OVERVIEW_PAYLOAD: OverviewResponse = {
  rows: [
    {
      server_id: '1',
      display_name: 'compute-a',
      online: true,
      last_seen: '2026-12-02T10:01:00+08:00',
      cpu: null,
      memory: null,
      filesystems_sampled_at: '2026-12-02T10:00:00+08:00',
      filesystems: [
        {
          mountpoint: '/',
          source: '/dev/nvme0n1p2',
          filesystem_type: 'ext4',
          sampled_at: '2026-12-02T10:00:00+08:00',
          used_bytes: '85899345920', // 80 GiB
          total_bytes: '107374182400', // 100 GiB
          available_bytes: '21474836480', // 20 GiB
          used_percent: 80,
        },
        {
          mountpoint: '/var/lib/docker',
          source: '/dev/nvme0n1p2',
          filesystem_type: 'ext4',
          sampled_at: '2026-12-02T10:00:01+08:00',
          used_bytes: '85899345920',
          total_bytes: '107374182400',
          available_bytes: '21474836480',
          used_percent: 80,
        },
        {
          mountpoint: '/scratch',
          source: '/dev/sda1',
          filesystem_type: 'xfs',
          sampled_at: '2026-12-02T10:00:02+08:00',
          used_bytes: '0',
          total_bytes: '966367641600', // 900 GiB
          available_bytes: '966367641600',
          used_percent: 0,
        },
        {
          mountpoint: '/mnt/nfs',
          source: '10.0.0.1:/export',
          filesystem_type: 'nfs4',
          sampled_at: '2026-12-02T10:00:05+08:00',
          used_bytes: null,
          total_bytes: null,
          available_bytes: null,
          used_percent: null,
        },
      ],
      gpus: [],
    },
    {
      server_id: '2',
      display_name: 'compute-b',
      online: false,
      last_seen: '2026-12-01T18:00:00+08:00',
      cpu: null,
      memory: null,
      filesystems_sampled_at: '2026-12-01T17:59:00+08:00',
      filesystems: [
        {
          mountpoint: '/',
          source: '/dev/nvme0n1p1',
          filesystem_type: 'ext4',
          sampled_at: '2026-12-01T17:59:00+08:00',
          used_bytes: '214748364800', // 200 GiB
          total_bytes: '429496729600', // 400 GiB
          available_bytes: '214748364800',
          used_percent: 50,
        },
      ],
      gpus: [],
    },
  ],
};

function setupDiskApiMock(requestedUrls: string[]) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    requestedUrls.push(url);

    if (url.startsWith('/api/v1/servers')) {
      return jsonResponse({
        rows: [
          {
            id: '1',
            uuid: '11111111-1111-1111-1111-111111111111',
            display_name: 'compute-a',
            last_seen: '2026-12-02T10:01:00+08:00',
            online: true,
          },
          {
            id: '2',
            uuid: '22222222-2222-2222-2222-222222222222',
            display_name: 'compute-b',
            last_seen: '2026-12-01T18:00:00+08:00',
            online: false,
          },
        ],
      });
    }

    if (url === '/api/v1/overview') {
      return jsonResponse(DISK_OVERVIEW_PAYLOAD);
    }

    if (url.startsWith('/api/v1/users')) {
      return jsonResponse({
        rows: [{ server_id: '1', uid: 1001, username: 'alice', default_selected: true }],
      });
    }

    if (url.startsWith('/api/v1/disk/current')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            uid: 1001,
            username: 'alice',
            timestamp: '2026-12-02T09:59:00+08:00',
            home_path: '/home/alice',
            used_bytes: '53687091200',
          },
        ],
      });
    }

    return jsonResponse({ rows: [] });
  });
}

describe('Disk page: filesystems default tab, sidebar naming, deep links, refresh, and narrow layout', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('uses "磁盘" in sidebar and header, renders filesystem and user sections together, and retains filesystem details', async () => {
    const requestedUrls: string[] = [];
    setupDiskApiMock(requestedUrls);

    const user = userEvent.setup();
    renderAt('/network');

    // Sidebar menu item is renamed from "家目录容量" to "磁盘"
    expect(screen.queryByText('家目录容量')).not.toBeInTheDocument();
    const diskMenuItem = await screen.findByText('磁盘');
    await user.click(diskMenuItem);

    // Both filesystem and user usage sections appear on the same page.
    expect(await screen.findByRole('heading', { level: 1, name: '磁盘' })).toBeInTheDocument();
    expect(await screen.findByText('/home/alice')).toBeInTheDocument();

    // Both servers rendered grouped independently
    const server1Group = await screen.findByTestId('disk-fs-server-1');
    const server2Group = screen.getByTestId('disk-fs-server-2');
    expect(within(server1Group).getByText('compute-a')).toBeInTheDocument();
    expect(within(server1Group).getByText('综合占用率 8.0%')).toBeInTheDocument();
    expect(within(server1Group).getByText('部分挂载容量不可用')).toBeInTheDocument();
    expect(within(server2Group).getByText('compute-b')).toBeInTheDocument();
    expect(within(server2Group).getByText('综合占用率 50.0%')).toBeInTheDocument();

    // Duplicate sources are BOTH preserved in detail rows
    const rootRow = within(server1Group).getByTestId('disk-fs-row-1-/');
    const dockerRow = within(server1Group).getByTestId('disk-fs-row-1-/var/lib/docker');
    expect(within(rootRow).getByText('/dev/nvme0n1p2')).toBeInTheDocument();
    expect(within(rootRow).getByText('ext4')).toBeInTheDocument();
    expect(within(rootRow).getByText('80.00 GiB')).toBeInTheDocument();
    expect(within(rootRow).getByText('100.00 GiB')).toBeInTheDocument();
    expect(within(rootRow).getByText('80.0%')).toBeInTheDocument();
    expect(within(rootRow).getByText('2026-12-02 10:00:00')).toBeInTheDocument();

    expect(within(dockerRow).getByText('/dev/nvme0n1p2')).toBeInTheDocument();
    expect(within(dockerRow).getByText('同源重复')).toBeInTheDocument();
    expect(within(dockerRow).getByText('2026-12-02 10:00:01')).toBeInTheDocument();

    // Valid zero mount renders 0 B and 0.0% with progressbar at 0
    const scratchRow = within(server1Group).getByTestId('disk-fs-row-1-/scratch');
    expect(within(scratchRow).getByText('0 B')).toBeInTheDocument();
    expect(within(scratchRow).getByText('0.0%')).toBeInTheDocument();
    expect(within(scratchRow).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');

    // Unavailable mount is preserved and NEVER displays 0 B or 0.0%
    const nfsRow = within(server1Group).getByTestId('disk-fs-row-1-/mnt/nfs');
    expect(within(nfsRow).getByText('10.0.0.1:/export')).toBeInTheDocument();
    expect(within(nfsRow).getByText('nfs4')).toBeInTheDocument();
    expect(within(nfsRow).getByText('容量不可用')).toBeInTheDocument();
    expect(within(nfsRow).getByText('2026-12-02 10:00:05')).toBeInTheDocument();
    expect(within(nfsRow).queryByText('0 B')).not.toBeInTheDocument();
    expect(within(nfsRow).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(nfsRow).queryByRole('progressbar')).not.toBeInTheDocument();

    // User snapshots load with the filesystem overview.
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/current'))).toBe(true);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/history'))).toBe(false);
  });

  it('filters both disk sections by ?server=<id>', async () => {
    const requestedUrls: string[] = [];
    setupDiskApiMock(requestedUrls);

    renderAt('/disk?server=2');

    expect(await screen.findByTestId('disk-fs-server-2')).toBeInTheDocument();
    expect(screen.queryByTestId('disk-fs-server-1')).not.toBeInTheDocument();
    expect(requestedUrls.filter((u) => u === '/api/v1/overview')).toHaveLength(1);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/current'))).toBe(true);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/history'))).toBe(false);
  });

  it('keeps legacy tab=current links working while rendering both sections', async () => {
    const requestedUrls: string[] = [];
    setupDiskApiMock(requestedUrls);

    renderAt('/disk?tab=current&server=1');

    expect(await screen.findByText('/home/alice')).toBeInTheDocument();
    expect(screen.getByTestId('disk-fs-server-1')).toBeInTheDocument();
    expect(screen.getByText('家目录统计值之和')).toBeInTheDocument();

    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/current'))).toBe(true);
    expect(
      requestedUrls.some((u) => u.startsWith('/api/v1/disk/current') && u.includes('server_id=1')),
    ).toBe(true);
    expect(requestedUrls.some((u) => u === '/api/v1/overview')).toBe(true);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/history'))).toBe(false);
  });

  it('opens user usage for old history links without requesting disk history', async () => {
    const requestedUrls: string[] = [];
    setupDiskApiMock(requestedUrls);

    renderAt('/disk?tab=history&server=1&preset=30d');

    expect(await screen.findByText('/home/alice')).toBeInTheDocument();
    expect(screen.getByTestId('disk-fs-server-1')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '时间筛选' })).toBeNull();
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/history'))).toBe(false);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/current') && u.includes('server_id=1'))).toBe(true);
  });

  it('refreshes filesystems every 60s without overlapping in-flight requests while both sections are visible', async () => {
    vi.useFakeTimers();

    const deferredResolvers: Array<(res: Response) => void> = [];
    let overviewCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/overview') {
        overviewCalls += 1;
        return new Promise<Response>((resolve) => {
          deferredResolvers.push(resolve);
        });
      }
      return Promise.resolve(jsonResponse({ rows: [] }));
    });

    renderAt('/disk');

    await act(async () => {
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(1);

    // 60s elapses while request #1 is still in flight -> must NOT overlap
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(1);

    // Clicking manual refresh while in flight -> must NOT overlap
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(1);

    // Resolve request #1
    await act(async () => {
      deferredResolvers[0](jsonResponse(DISK_OVERVIEW_PAYLOAD));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId('disk-fs-server-1')).toBeInTheDocument();

    // Next 60s triggers request #2
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(2);

    await act(async () => {
      deferredResolvers[1](jsonResponse(DISK_OVERVIEW_PAYLOAD));
      await Promise.resolve();
      await Promise.resolve();
    });

    // The filesystem refresh remains active because both sections stay on the page.
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(3);
  });

  it('preserves stale filesystem snapshot when manual refresh fails and recovers on retry', async () => {
    let attempt = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/overview') {
        attempt += 1;
        if (attempt === 1) {
          return jsonResponse(DISK_OVERVIEW_PAYLOAD);
        }
        if (attempt === 2) {
          return jsonResponse({ error: 'overview timeout' }, 503);
        }
        return jsonResponse({
          rows: [
            {
              ...DISK_OVERVIEW_PAYLOAD.rows[0],
              filesystems: [
                {
                  mountpoint: '/',
                  source: '/dev/nvme0n1p2',
                  filesystem_type: 'ext4',
                  sampled_at: '2026-12-02T10:02:00+08:00',
                  used_bytes: '96636764160', // 90 GiB
                  total_bytes: '107374182400', // 100 GiB
                  available_bytes: '10737418240',
                  used_percent: 90,
                },
              ],
            },
          ],
        });
      }
      return jsonResponse({ rows: [] });
    });

    const user = userEvent.setup();
    renderAt('/disk');

    expect(await screen.findByTestId('disk-fs-row-1-/')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /刷新/ }));
    expect(
      await screen.findByText('刷新文件系统容量快照失败，当前保留上次成功数据'),
    ).toBeInTheDocument();
    expect(screen.getByText('刷新失败 · 显示旧快照')).toBeInTheDocument();
    expect(screen.getByTestId('disk-fs-row-1-/')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /重试/ }));
    expect(await screen.findByText('90.0%')).toBeInTheDocument();
    expect(
      screen.queryByText('刷新文件系统容量快照失败，当前保留上次成功数据'),
    ).not.toBeInTheDocument();
  });

  it('switches /disk filesystems layout from table (wide) to stacked cards (narrow)', async () => {
    const requestedUrls: string[] = [];
    setupDiskApiMock(requestedUrls);

    // Wide viewport
    const { unmount } = renderAt('/disk');
    const wideGroup = await screen.findByTestId('disk-fs-server-1');
    expect(wideGroup).toHaveAttribute('data-layout', 'table');
    expect(within(wideGroup).getByTestId('disk-fs-row-1-/')).toBeInTheDocument();
    unmount();

    // Narrow viewport (< 768px)
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: query.includes('max-width: 575px'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });

    renderAt('/disk');
    await waitFor(() => {
      const narrowGroup = screen.getByTestId('disk-fs-server-1');
      expect(narrowGroup).toHaveAttribute('data-layout', 'cards');
      expect(within(narrowGroup).getByTestId('disk-fs-item-1-/')).toBeInTheDocument();
      expect(within(narrowGroup).getByTestId('disk-fs-item-1-/var/lib/docker')).toBeInTheDocument();
      expect(within(narrowGroup).getByTestId('disk-fs-item-1-/mnt/nfs')).toBeInTheDocument();
    });
  });
});
