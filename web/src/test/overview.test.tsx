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

function renderOverview() {
  return render(
    <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }}>
      <MemoryRouter initialEntries={['/overview']}>
        <AppRoutes />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

const FULL_OVERVIEW_PAYLOAD: OverviewResponse = {
  rows: [
    {
      server_id: '1',
      display_name: 'compute-a',
      online: true,
      last_seen: '2026-12-02T08:01:15+08:00',
      cpu: {
        window_start: '2026-12-02T08:00:00+08:00',
        window_end: '2026-12-02T08:01:00+08:00',
        observed_seconds: 60,
        utilization_percent: 32.5,
      },
      memory: {
        sampled_at: '2026-12-02T08:01:10+08:00',
        used_bytes: '68719476736',
        total_bytes: '274877906944',
        used_percent: 25,
      },
      filesystems_sampled_at: '2026-12-02T08:01:00+08:00',
      filesystems: [
        {
          mountpoint: '/',
          source: '/dev/nvme0n1p2',
          filesystem_type: 'ext4',
          sampled_at: '2026-12-02T08:01:00+08:00',
          used_bytes: '85899345920', // 80 GiB
          total_bytes: '107374182400', // 100 GiB (80%)
          available_bytes: '21474836480',
          used_percent: 80,
        },
        {
          // Duplicate bind mount of the exact same source/type/total/used -> counted ONCE in Overview summary
          mountpoint: '/var/lib/docker',
          source: '/dev/nvme0n1p2',
          filesystem_type: 'ext4',
          sampled_at: '2026-12-02T08:01:00+08:00',
          used_bytes: '85899345920',
          total_bytes: '107374182400',
          available_bytes: '21474836480',
          used_percent: 80,
        },
        {
          mountpoint: '/data',
          source: '/dev/sda1',
          filesystem_type: 'xfs',
          sampled_at: '2026-12-02T08:01:02+08:00',
          used_bytes: '96636764160', // 90 GiB
          total_bytes: '966367641600', // 900 GiB (10%) -> weighted total = 170/1000 = 17.0%
          available_bytes: '869730877440',
          used_percent: 10,
        },
        {
          mountpoint: '/mnt/nfs',
          source: null,
          filesystem_type: 'nfs4',
          sampled_at: '2026-12-02T08:01:05+08:00',
          used_bytes: null,
          total_bytes: null,
          available_bytes: null,
          used_percent: null,
        },
      ],
      gpus: [
        {
          gpu_id: '10',
          uuid: 'GPU-11112222-3333-4444-5555-666677778888',
          index: 0,
          name: 'NVIDIA L40',
          window_start: '2026-12-02T08:00:00+08:00',
          window_end: '2026-12-02T08:01:00+08:00',
          sampled_at: '2026-12-02T08:01:00+08:00',
          memory_sampled_at: '2026-12-02T08:00:55+08:00',
          observed_seconds: 58.5,
          memory_used_bytes: '21474836480',
          memory_total_bytes: '48318382080',
          memory_used_percent: 44.4,
          gpu_core_utilization_percent: 61.2,
          gpu_bandwidth_utilization_percent: 27.8,
          occupants: {
            complete: false,
            users: [
              { uid: 1001, username: 'alice', memory_used_bytes: '16106127360' },
              { uid: 1003, username: null, memory_used_bytes: null },
            ],
          },
        },
        {
          gpu_id: '11',
          uuid: 'GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          index: 1,
          name: 'NVIDIA L40',
          window_start: '2026-12-02T08:00:00+08:00',
          window_end: '2026-12-02T08:01:00+08:00',
          sampled_at: '2026-12-02T08:00:59+08:00',
          memory_sampled_at: '2026-12-02T08:00:59+08:00',
          observed_seconds: 60,
          memory_used_bytes: '0',
          memory_total_bytes: '48318382080',
          memory_used_percent: 0,
          gpu_core_utilization_percent: 0,
          gpu_bandwidth_utilization_percent: 0,
          occupants: { complete: true, users: [] },
        },
      ],
    },
    {
      server_id: '2',
      display_name: 'compute-b',
      online: false,
      last_seen: '2026-12-01T18:00:00+08:00',
      cpu: {
        window_start: '2026-12-01T17:58:00+08:00',
        window_end: '2026-12-01T17:59:00+08:00',
        observed_seconds: 60,
        utilization_percent: 12.4,
      },
      memory: {
        sampled_at: '2026-12-01T17:59:30+08:00',
        used_bytes: '34359738368',
        total_bytes: '137438953472',
        used_percent: 25,
      },
      filesystems_sampled_at: '2026-12-01T17:59:00+08:00',
      filesystems: [],
      gpus: [
        {
          gpu_id: '20',
          uuid: 'GPU-99999999-8888-7777-6666-555555555555',
          index: null,
          name: 'NVIDIA RTX PRO 6000',
          window_start: null,
          window_end: null,
          sampled_at: null,
          memory_sampled_at: null,
          observed_seconds: 0,
          memory_used_bytes: null,
          memory_total_bytes: '103079215104',
          memory_used_percent: null,
          gpu_core_utilization_percent: null,
          gpu_bandwidth_utilization_percent: null,
        },
      ],
    },
    {
      server_id: '3',
      display_name: 'cpu-node',
      online: true,
      last_seen: '2026-12-02T08:01:12+08:00',
      cpu: null,
      memory: null,
      filesystems_sampled_at: null,
      filesystems: [],
      gpus: [],
    },
  ],
};

describe('Overview per-minute resource snapshot', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('renders multiple servers with a single capacity-weighted disk occupancy percentage, snapshot time, /disk link, per-GPU cards, and offline retained samples', async () => {
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({
          rows: [
            {
              id: '1',
              uuid: '11111111-1111-1111-1111-111111111111',
              display_name: 'compute-a',
              last_seen: '2026-12-02T08:01:15+08:00',
              online: true,
            },
            {
              id: '2',
              uuid: '22222222-2222-2222-2222-222222222222',
              display_name: 'compute-b',
              last_seen: '2026-12-01T18:00:00+08:00',
              online: false,
            },
            {
              id: '3',
              uuid: '33333333-3333-3333-3333-333333333333',
              display_name: 'cpu-node',
              last_seen: '2026-12-02T08:01:12+08:00',
              online: true,
            },
          ],
        });
      }

      if (url === '/api/v1/overview') {
        return jsonResponse(FULL_OVERVIEW_PAYLOAD);
      }

      if (url.startsWith('/api/v1/gpu/hosts')) {
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              observed_card_hours: 48,
              occupied_card_hours: 24,
              idle_card_hours: 24,
              occupancy_percent: 50,
            },
          ],
        });
      }

      if (url.startsWith('/api/v1/gpu/devices')) {
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              gpu_id: '10',
              uuid: 'GPU-11112222-3333-4444-5555-666677778888',
              name: 'NVIDIA L40',
              observed_card_hours: 24,
            },
            {
              server_id: '1',
              gpu_id: '11',
              uuid: 'GPU-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
              name: 'NVIDIA L40',
              observed_card_hours: 24,
            },
          ],
        });
      }

      return jsonResponse({ rows: [] });
    });

    renderOverview();

    // Server 1 (online, multi-mount, multi-GPU)
    const server1 = await screen.findByTestId('overview-server-1');
    expect(within(server1).getByText('compute-a')).toBeInTheDocument();
    expect(within(server1).getByText('在线')).toBeInTheDocument();
    expect(within(server1).queryByText(/最近心跳/)).not.toBeInTheDocument();
    expect(screen.queryByText(/暂无统一实时快照总览接口/)).not.toBeInTheDocument();

    // CPU, Memory, and Disk cards all live in the same host resource grid
    const hostGrid1 = within(server1).getByTestId('overview-host-grid-1');
    const cpu1 = within(hostGrid1).getByTestId('overview-cpu-1');
    expect(within(cpu1).getByText('32.5%')).toBeInTheDocument();
    expect(within(cpu1).queryByText(/窗口：/)).not.toBeInTheDocument();
    expect(within(cpu1).queryByText(/有效观测：/)).not.toBeInTheDocument();

    const mem1 = within(hostGrid1).getByTestId('overview-memory-1');
    expect(within(mem1).getByText('64.00 GiB / 256.00 GiB')).toBeInTheDocument();
    expect(within(mem1).getByText('25.0%')).toBeInTheDocument();
    expect(within(mem1).queryByText(/采样时间：/)).not.toBeInTheDocument();

    // Combined server disk occupancy only (capacity-weighted + deduped + partial unavailable; NO per-mountpoint list on Overview)
    const disk1 = within(hostGrid1).getByTestId('overview-disk-1');
    expect(within(disk1).getByText('磁盘占用率')).toBeInTheDocument();
    expect(within(disk1).getByText('0.17 TiB / 0.98 TiB')).toBeInTheDocument();
    expect(within(disk1).getByTestId('overview-disk-percent-1')).toHaveTextContent('17.0%');
    expect(within(disk1).getByText('部分挂载容量不可用')).toBeInTheDocument();
    expect(within(disk1).queryByText(/快照时间：/)).not.toBeInTheDocument();
    expect(within(disk1).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '17');

    const diskLink1 = within(disk1).getByRole('link', { name: '磁盘' });
    expect(diskLink1).toHaveAttribute('href', '/disk?server=1');

    // Per-mountpoint details must NOT be listed on Overview
    expect(within(disk1).queryByText('/dev/nvme0n1p2')).not.toBeInTheDocument();
    expect(within(disk1).queryByText('/var/lib/docker')).not.toBeInTheDocument();
    expect(within(disk1).queryByText('/mnt/nfs')).not.toBeInTheDocument();
    expect(within(disk1).queryByText('80.0%')).not.toBeInTheDocument();
    expect(within(disk1).queryByText('10.0%')).not.toBeInTheDocument();

    // Per-GPU cards: GPU 0 active (different sampled_at vs memory_sampled_at) & GPU 1 true zero
    const gpu0 = within(server1).getByTestId('overview-gpu-1-10');
    expect(within(gpu0).getByText('GPU 0')).toBeInTheDocument();
    expect(within(gpu0).getByText('20.00 GiB')).toBeInTheDocument();
    expect(within(gpu0).getByText('61.2%')).toBeInTheDocument();
    expect(within(gpu0).getByText('27.8%')).toBeInTheDocument();
    expect(within(gpu0).queryByText('(NVML 显存访问)')).not.toBeInTheDocument();
    expect(within(gpu0).queryByText(/有效观测：/)).not.toBeInTheDocument();
    expect(within(gpu0).queryByText(/最新样本：/)).not.toBeInTheDocument();
    expect(within(gpu0).queryByText(/显存采样：/)).not.toBeInTheDocument();
    const occupants = within(gpu0).getByRole('list', { name: '占用用户' });
    expect(within(occupants).getByText('alice')).toBeInTheDocument();
    expect(within(occupants).getByText('15.00 GiB')).toBeInTheDocument();
    expect(within(occupants).getByText('UID 1003')).toBeInTheDocument();
    expect(within(occupants).getByText('显存未知')).toBeInTheDocument();
    expect(within(gpu0).getByText('进程列表可能不完整')).toBeInTheDocument();

    const gpu1 = within(server1).getByTestId('overview-gpu-1-11');
    expect(within(gpu1).getByText('GPU 1')).toBeInTheDocument();
    expect(within(gpu1).getByText('无占用进程')).toBeInTheDocument();
    expect(within(gpu1).getByText('0 B')).toBeInTheDocument();
    expect(within(gpu1).getAllByText('0.0%').length).toBeGreaterThanOrEqual(2);
    const gpu1Bars = within(gpu1).getAllByRole('progressbar');
    expect(gpu1Bars).toHaveLength(3);
    for (const bar of gpu1Bars) {
      expect(bar).toHaveAttribute('aria-valuenow', '0');
    }

    // Server 2 (offline, retained samples, empty-enumerated filesystems, missing GPU samples)
    const server2 = screen.getByTestId('overview-server-2');
    expect(within(server2).getByText('compute-b')).toBeInTheDocument();
    expect(within(server2).getByText('离线')).toBeInTheDocument();
    expect(within(server2).queryByText(/保留离线前最近采样/)).not.toBeInTheDocument();
    expect(within(server2).queryByText(/最近心跳/)).not.toBeInTheDocument();
    expect(within(server2).getByText('12.4%')).toBeInTheDocument();
    const disk2 = within(server2).getByTestId('overview-disk-2');
    expect(within(disk2).getByText('无可统计挂载')).toBeInTheDocument();
    expect(within(disk2).queryByText(/快照时间：/)).not.toBeInTheDocument();
    expect(within(disk2).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(disk2).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(within(disk2).getByRole('link', { name: '磁盘' })).toHaveAttribute(
      'href',
      '/disk?server=2',
    );

    const gpu20 = within(server2).getByTestId('overview-gpu-2-20');
    expect(within(gpu20).getByText('索引未知')).toBeInTheDocument();
    expect(within(gpu20).getByText('NVIDIA RTX PRO 6000')).toBeInTheDocument();
    expect(within(gpu20).queryByText(/窗口：/)).not.toBeInTheDocument();
    expect(within(gpu20).getByText('离线，当前占用未知')).toBeInTheDocument();
    expect(within(gpu20).queryByText('0 B')).not.toBeInTheDocument();
    expect(within(gpu20).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(gpu20).queryByRole('progressbar')).not.toBeInTheDocument();

    // Server 3 (online, null cpu/memory/filesystems_sampled_at, no GPUs)
    const server3 = screen.getByTestId('overview-server-3');
    const cpu3 = within(server3).getByTestId('overview-cpu-3');
    expect(within(cpu3).getByText('暂无有效采样')).toBeInTheDocument();
    expect(within(cpu3).queryByText('0.0%')).not.toBeInTheDocument();

    const mem3 = within(server3).getByTestId('overview-memory-3');
    expect(within(mem3).getByText('暂无有效采样')).toBeInTheDocument();
    expect(within(mem3).queryByText('0 B')).not.toBeInTheDocument();

    const disk3 = within(server3).getByTestId('overview-disk-3');
    expect(within(disk3).getByText('暂无快照')).toBeInTheDocument();
    expect(within(disk3).queryByText(/快照时间：/)).not.toBeInTheDocument();
    expect(within(disk3).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(disk3).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(within(disk3).getByRole('link', { name: '磁盘' })).toHaveAttribute(
      'href',
      '/disk?server=3',
    );
    expect(within(server3).queryByRole('button', { name: '磁盘' })).not.toBeInTheDocument();
    expect(within(server3).getByText('未登记 GPU 设备')).toBeInTheDocument();

    // Single /api/v1/overview request; never calls old CPU/Memory/Disk summary endpoints
    expect(requestedUrls.filter((u) => u === '/api/v1/overview')).toHaveLength(1);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/cpu/hosts'))).toBe(false);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/memory/hosts'))).toBe(false);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/current'))).toBe(false);
  });

  it('refreshes /api/v1/overview every 60s without overlapping in-flight requests', async () => {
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

      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(jsonResponse({ rows: [] }));
      }
      return Promise.resolve(jsonResponse({ rows: [] }));
    });

    renderOverview();

    // Flush initial effect
    await act(async () => {
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(1);

    // Advance 60s while request #1 is STILL in-flight -> MUST NOT launch overlapping request!
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(1);

    // Clicking manual refresh while still in-flight must also NOT overlap
    fireEvent.click(screen.getByRole('button', { name: /立即刷新/ }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(1);

    // Resolve request #1
    await act(async () => {
      deferredResolvers[0](jsonResponse(FULL_OVERVIEW_PAYLOAD));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('32.5%')).toBeInTheDocument();

    // Advance 60s now that request #1 finished -> launches request #2
    await act(async () => {
      vi.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(2);

    // Resolve request #2 with updated CPU value
    const updatedPayload: OverviewResponse = {
      rows: [
        {
          ...FULL_OVERVIEW_PAYLOAD.rows[0],
          cpu: {
            window_start: '2026-12-02T08:01:00+08:00',
            window_end: '2026-12-02T08:02:00+08:00',
            observed_seconds: 60,
            utilization_percent: 71.5,
          },
        },
      ],
    };
    await act(async () => {
      deferredResolvers[1](jsonResponse(updatedPayload));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('71.5%')).toBeInTheDocument();

    // Disable 60s auto-refresh switch and verify no further automatic calls happen
    fireEvent.click(screen.getByRole('switch'));
    await act(async () => {
      vi.advanceTimersByTime(120_000);
      await Promise.resolve();
    });
    expect(overviewCalls).toBe(2);
  });

  it('preserves stale overview values when a refresh fails and recovers on retry', async () => {
    let overviewAttempt = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url === '/api/v1/overview') {
        overviewAttempt += 1;
        if (overviewAttempt === 1) {
          return jsonResponse(FULL_OVERVIEW_PAYLOAD);
        }
        if (overviewAttempt === 2) {
          return jsonResponse({ error: 'query timed out' }, 503);
        }
        return jsonResponse({
          rows: [
            {
              ...FULL_OVERVIEW_PAYLOAD.rows[0],
              cpu: {
                window_start: '2026-12-02T08:02:00+08:00',
                window_end: '2026-12-02T08:03:00+08:00',
                observed_seconds: 60,
                utilization_percent: 84.0,
              },
            },
          ],
        });
      }

      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({ rows: [] });
      }
      return jsonResponse({ rows: [] });
    });

    const user = userEvent.setup();
    renderOverview();

    // Initial snapshot loaded
    expect(await screen.findByText('32.5%')).toBeInTheDocument();

    // Trigger manual refresh -> returns 503 error
    await user.click(screen.getByRole('button', { name: /立即刷新/ }));

    expect(
      await screen.findByText('刷新总览资源快照失败，当前保留上次成功数据'),
    ).toBeInTheDocument();
    expect(screen.getByText(/query timed out/)).toBeInTheDocument();
    expect(screen.getByText('刷新失败 · 显示旧快照')).toBeInTheDocument();

    // Stale values MUST remain visible!
    expect(screen.getByText('compute-a')).toBeInTheDocument();
    expect(screen.getByText('32.5%')).toBeInTheDocument();
    expect(screen.getByText('61.2%')).toBeInTheDocument();

    // Retry succeeds -> updates value and clears error banner
    await user.click(screen.getByRole('button', { name: /重试/ }));
    expect(await screen.findByText('84.0%')).toBeInTheDocument();
    expect(
      screen.queryByText('刷新总览资源快照失败，当前保留上次成功数据'),
    ).not.toBeInTheDocument();
  });

  it('keeps other available modules visible when /api/v1/overview or GPU summary fails independently', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url === '/api/v1/overview') {
        return jsonResponse({ error: 'database unavailable' }, 500);
      }
      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({
          rows: [
            {
              id: '1',
              uuid: '11111111-1111-1111-1111-111111111111',
              display_name: 'compute-a',
              last_seen: '2026-12-02T08:01:15+08:00',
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
      if (url.startsWith('/api/v1/gpu/hosts')) {
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              observed_card_hours: 10,
              occupied_card_hours: 6,
              occupancy_percent: 60,
            },
          ],
        });
      }
      if (url.startsWith('/api/v1/gpu/devices')) {
        return jsonResponse({ error: 'gpu devices failed' }, 500);
      }
      return jsonResponse({ rows: [] });
    });

    renderOverview();

    // Overview failed, but top server count & GPU host occupancy stay available
    expect(await screen.findByText('加载总览资源快照失败')).toBeInTheDocument();
    expect(screen.getByText('总览资源快照暂不可用')).toBeInTheDocument();
    expect(screen.getByText('2 台')).toBeInTheDocument();
    expect(screen.getByText('60.0%')).toBeInTheDocument();

    // Failed GPU devices summary must show "—" rather than "0 卡" and mark unavailable state
    expect(screen.getByText(/顶部 GPU 时段汇总 \(今天\) 加载失败/)).toBeInTheDocument();
    expect(screen.queryByText('0 卡')).not.toBeInTheDocument();
    expect(screen.getByTestId('overview-gpu-summary-devices')).toHaveClass('is-unavailable');
    expect(screen.getByTestId('overview-gpu-summary-occupancy')).not.toHaveClass('is-unavailable');
  });

  it('changes the GPU period summary independently from the live snapshot', async () => {
    let overviewCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url === '/api/v1/overview') {
        overviewCalls += 1;
        return jsonResponse(FULL_OVERVIEW_PAYLOAD);
      }
      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({ rows: [] });
      }
      if (url.startsWith('/api/v1/gpu/hosts')) {
        if (url.includes('preset=7d')) {
          return jsonResponse({
            rows: [
              {
                server_id: '1',
                observed_card_hours: 100,
                occupied_card_hours: 85,
                occupancy_percent: 85,
              },
            ],
          });
        }
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              observed_card_hours: 100,
              occupied_card_hours: 40,
              occupancy_percent: 40,
            },
          ],
        });
      }
      if (url.startsWith('/api/v1/gpu/devices')) {
        if (url.includes('preset=7d')) {
          return jsonResponse({
            rows: [
              { server_id: '1', gpu_id: '10', uuid: 'u1', name: 'L40', observed_card_hours: 50 },
              { server_id: '1', gpu_id: '11', uuid: 'u2', name: 'L40', observed_card_hours: 50 },
              { server_id: '2', gpu_id: '20', uuid: 'u3', name: 'PRO', observed_card_hours: 50 },
            ],
          });
        }
        return jsonResponse({
          rows: [
            { server_id: '1', gpu_id: '10', uuid: 'u1', name: 'L40', observed_card_hours: 20 },
          ],
        });
      }
      return jsonResponse({ rows: [] });
    });

    const user = userEvent.setup();
    renderOverview();

    // Verify today's KPIs + snapshot
    expect(await screen.findByText('40.0%')).toBeInTheDocument();
    const metricCards = screen.getAllByTestId('metric-card');
    expect(within(metricCards[1]).getByText('1 卡')).toBeInTheDocument();
    expect(within(metricCards[2]).getByText('40.0%')).toBeInTheDocument();
    expect(screen.getByText('32.5%')).toBeInTheDocument();
    expect(overviewCalls).toBe(1);
    const timeGroup = screen.getByRole('radiogroup', { name: '快捷时间' });
    expect(within(timeGroup).getAllByRole('radio')).toHaveLength(5);
    expect(within(timeGroup).getByRole('radio', { name: '今天' })).toBeChecked();

    // Switch top period to 7d
    await user.click(within(timeGroup).getByText('近 7 天'));

    // Top GPU KPIs update to 7d
    await waitFor(() => {
      const updatedCards = screen.getAllByTestId('metric-card');
      expect(within(updatedCards[1]).getByText('3 卡')).toBeInTheDocument();
      expect(within(updatedCards[2]).getByText('85.0%')).toBeInTheDocument();
    });

    // Resource snapshot was NOT refetched and values did NOT change
    expect(overviewCalls).toBe(1);
    expect(screen.getByText('32.5%')).toBeInTheDocument();
    expect(screen.getByText('61.2%')).toBeInTheDocument();
    expect(screen.getByText('64.00 GiB / 256.00 GiB')).toBeInTheDocument();
  });

  it('distinguishes true zero CPU/Memory from non-null CPU/Memory with null metric fields', async () => {
    const zeroAndPartialNullPayload: OverviewResponse = {
      rows: [
        {
          server_id: '10',
          display_name: 'idle-zero-node',
          online: true,
          last_seen: '2026-12-02T09:00:05+08:00',
          cpu: {
            window_start: '2026-12-02T08:59:00+08:00',
            window_end: '2026-12-02T09:00:00+08:00',
            observed_seconds: 60,
            utilization_percent: 0,
          },
          memory: {
            sampled_at: '2026-12-02T09:00:00+08:00',
            used_bytes: '0',
            total_bytes: '68719476736',
            used_percent: 0,
          },
          filesystems_sampled_at: '2026-12-02T09:00:00+08:00',
          filesystems: [],
          gpus: [],
        },
        {
          server_id: '11',
          display_name: 'partial-null-node',
          online: true,
          last_seen: '2026-12-02T09:00:05+08:00',
          cpu: {
            window_start: '2026-12-02T08:59:00+08:00',
            window_end: '2026-12-02T09:00:00+08:00',
            observed_seconds: 60,
            utilization_percent: null,
          },
          memory: {
            sampled_at: '2026-12-02T09:00:00+08:00',
            used_bytes: null,
            total_bytes: '68719476736',
            used_percent: null,
          },
          filesystems_sampled_at: null,
          filesystems: [],
          gpus: [],
        },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/overview') {
        return jsonResponse(zeroAndPartialNullPayload);
      }
      return jsonResponse({ rows: [] });
    });

    renderOverview();

    const zeroCpu = await screen.findByTestId('overview-cpu-10');
    expect(within(zeroCpu).getByText('0.0%')).toBeInTheDocument();
    expect(within(zeroCpu).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');

    const zeroMem = screen.getByTestId('overview-memory-10');
    expect(within(zeroMem).getByText('0 B / 64.00 GiB')).toBeInTheDocument();
    expect(within(zeroMem).getByText('0.0%')).toBeInTheDocument();
    expect(within(zeroMem).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');

    const nullCpu = screen.getByTestId('overview-cpu-11');
    expect(within(nullCpu).getByText('缺失')).toBeInTheDocument();
    expect(within(nullCpu).getByText('无有效计数')).toBeInTheDocument();
    expect(within(nullCpu).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(nullCpu).queryByRole('progressbar')).not.toBeInTheDocument();

    const nullMem = screen.getByTestId('overview-memory-11');
    expect(within(nullMem).getByText('缺失 / 64.00 GiB')).toBeInTheDocument();
    expect(within(nullMem).queryByText('0 B')).not.toBeInTheDocument();
    expect(within(nullMem).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(nullMem).queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('distinguishes valid zero disk occupancy from all-unavailable mounts and navigates from Overview to /disk?server=<id>', async () => {
    const diskStatesPayload: OverviewResponse = {
      rows: [
        FULL_OVERVIEW_PAYLOAD.rows[0],
        {
          server_id: '20',
          display_name: 'zero-disk-node',
          online: true,
          last_seen: '2026-12-02T09:00:05+08:00',
          cpu: null,
          memory: null,
          filesystems_sampled_at: '2026-12-02T09:00:00+08:00',
          filesystems: [
            {
              mountpoint: '/scratch',
              source: '/dev/nvme1n1',
              filesystem_type: 'xfs',
              sampled_at: '2026-12-02T09:00:00+08:00',
              used_bytes: '0',
              total_bytes: '9007199254740993',
              available_bytes: '9007199254740993',
              used_percent: 0,
            },
          ],
          gpus: [],
        },
        {
          server_id: '21',
          display_name: 'broken-disk-node',
          online: true,
          last_seen: '2026-12-02T09:00:05+08:00',
          cpu: null,
          memory: null,
          filesystems_sampled_at: '2026-12-02T09:00:00+08:00',
          filesystems: [
            {
              mountpoint: '/mnt/stale-nfs',
              source: '10.0.0.1:/stale',
              filesystem_type: 'nfs4',
              sampled_at: '2026-12-02T09:00:00+08:00',
              used_bytes: null,
              total_bytes: null,
              available_bytes: null,
              used_percent: null,
            },
          ],
          gpus: [],
        },
      ],
    };

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url === '/api/v1/overview') {
        return jsonResponse(diskStatesPayload);
      }
      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({
          rows: diskStatesPayload.rows.map((r) => ({
            id: r.server_id,
            uuid: `00000000-0000-0000-0000-0000000000${r.server_id.padStart(2, '0')}`,
            display_name: r.display_name,
            last_seen: r.last_seen,
            online: r.online,
          })),
        });
      }
      return jsonResponse({ rows: [] });
    });

    const user = userEvent.setup();
    renderOverview();

    // Valid zero disk occupancy renders 0.00 TiB / total TiB and 0.0% with a real progressbar at 0
    const zeroDisk = await screen.findByTestId('overview-disk-20');
    expect(within(zeroDisk).getByText('0.00 TiB / 8192.00 TiB')).toBeInTheDocument();
    expect(within(zeroDisk).getByTestId('overview-disk-percent-20')).toHaveTextContent('0.0%');
    expect(within(zeroDisk).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    expect(within(zeroDisk).queryByText('部分挂载容量不可用')).not.toBeInTheDocument();

    // All-unavailable disk mounts must NOT show 0.0% or a progressbar
    const brokenDisk = screen.getByTestId('overview-disk-21');
    expect(within(brokenDisk).getByText('磁盘容量不可用')).toBeInTheDocument();
    expect(within(brokenDisk).queryByText(/快照时间：/)).not.toBeInTheDocument();
    expect(within(brokenDisk).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(brokenDisk).queryByRole('progressbar')).not.toBeInTheDocument();

    // Clicking "磁盘" link on Server 1 navigates to /disk?server=1 showing per-mountpoint details for Server 1 only
    const disk1 = screen.getByTestId('overview-disk-1');
    await user.click(within(disk1).getByRole('link', { name: '磁盘' }));

    expect(await screen.findByRole('heading', { level: 1, name: '磁盘' })).toBeInTheDocument();
    const server1FsGroup = await screen.findByTestId('disk-fs-server-1');
    expect(screen.queryByTestId('disk-fs-server-20')).not.toBeInTheDocument();
    expect(screen.queryByTestId('disk-fs-server-21')).not.toBeInTheDocument();

    // Duplicate sources and unavailable mounts are all preserved in /disk details
    expect(within(server1FsGroup).getByTestId('disk-fs-row-1-/')).toBeInTheDocument();
    expect(within(server1FsGroup).getByTestId('disk-fs-row-1-/var/lib/docker')).toBeInTheDocument();
    expect(within(server1FsGroup).getByTestId('disk-fs-row-1-/data')).toBeInTheDocument();
    expect(within(server1FsGroup).getByTestId('disk-fs-row-1-/mnt/nfs')).toBeInTheDocument();

    // The merged /disk page loads the latest home-directory section alongside filesystem details.
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/current'))).toBe(true);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/disk/history'))).toBe(false);
    expect(requestedUrls.some((u) => u.startsWith('/api/v1/users'))).toBe(true);
  });

  it('switches host metrics across 3-col (>=992px), 2-col (768-991px), and 1-col (<768px) layouts', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/overview') {
        return jsonResponse(FULL_OVERVIEW_PAYLOAD);
      }
      return jsonResponse({ rows: [] });
    });

    // Wide viewport (>= 992px)
    const wideView = renderOverview();
    const wideGpuGrid = await screen.findByTestId('overview-gpu-grid-1');
    const wideHostGrid = screen.getByTestId('overview-host-grid-1');
    expect(wideGpuGrid).toHaveAttribute('data-gpu-columns', '2');
    expect(wideGpuGrid).not.toHaveClass('is-single-col');
    expect(wideHostGrid).toHaveAttribute('data-host-columns', '3');
    expect(wideHostGrid).not.toHaveClass('is-two-col');
    expect(wideHostGrid).not.toHaveClass('is-single-col');
    wideView.unmount();

    // Medium viewport (768px - 991px)
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches:
          query.includes('min-width: 576px') ||
          query.includes('min-width: 768px'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });

    const mediumView = renderOverview();
    await waitFor(() => {
      const mediumGpuGrid = screen.getByTestId('overview-gpu-grid-1');
      const mediumHostGrid = screen.getByTestId('overview-host-grid-1');
      expect(mediumGpuGrid).toHaveAttribute('data-gpu-columns', '1');
      expect(mediumGpuGrid).toHaveClass('is-single-col');
      expect(mediumHostGrid).toHaveAttribute('data-host-columns', '2');
      expect(mediumHostGrid).toHaveClass('is-two-col');
      expect(mediumHostGrid).not.toHaveClass('is-single-col');
    });
    mediumView.unmount();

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

    renderOverview();
    await waitFor(() => {
      const narrowGpuGrid = screen.getByTestId('overview-gpu-grid-1');
      const narrowHostGrid = screen.getByTestId('overview-host-grid-1');
      expect(narrowGpuGrid).toHaveAttribute('data-gpu-columns', '1');
      expect(narrowGpuGrid).toHaveClass('is-single-col');
      expect(narrowHostGrid).toHaveAttribute('data-host-columns', '1');
      expect(narrowHostGrid).toHaveClass('is-single-col');
      expect(narrowHostGrid).not.toHaveClass('is-two-col');
    });
  });

  it('distinguishes top GPU summaries and 8-GPU host cards from concise host cards across wide and narrow layouts, and navigates via GPU detail links', async () => {
    const longModelName = 'NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation Edition (96GB ECC)';
    const eightGpuPayload: OverviewResponse = {
      rows: [
        {
          server_id: '80',
          display_name: 'gpu-8x-node',
          online: true,
          last_seen: '2026-12-02T10:15:00+08:00',
          cpu: {
            window_start: '2026-12-02T10:14:00+08:00',
            window_end: '2026-12-02T10:15:00+08:00',
            observed_seconds: 60,
            utilization_percent: 41.2,
          },
          memory: {
            sampled_at: '2026-12-02T10:15:00+08:00',
            used_bytes: '274877906944',
            total_bytes: '1099511627776',
            used_percent: 25,
          },
          filesystems_sampled_at: '2026-12-02T10:15:00+08:00',
          filesystems: [
            {
              mountpoint: '/',
              source: '/dev/nvme0n1p2',
              filesystem_type: 'ext4',
              sampled_at: '2026-12-02T10:15:00+08:00',
              used_bytes: '2199023255552',
              total_bytes: '8796093022208',
              available_bytes: '6597069766656',
              used_percent: 25,
            },
          ],
          gpus: [
            {
              gpu_id: '800',
              uuid: 'GPU-80000000-0000-0000-0000-000000000000',
              index: 0,
              name: longModelName,
              window_start: '2026-12-02T10:14:00+08:00',
              window_end: '2026-12-02T10:15:00+08:00',
              sampled_at: '2026-12-02T10:15:00+08:00',
              memory_sampled_at: '2026-12-02T10:14:58+08:00',
              observed_seconds: 60,
              memory_used_bytes: '48318382080',
              memory_total_bytes: '103079215104',
              memory_used_percent: 46.9,
              gpu_core_utilization_percent: 52.3,
              gpu_bandwidth_utilization_percent: 31.4,
            },
            {
              gpu_id: '801',
              uuid: 'GPU-80000000-0000-0000-0000-000000000001',
              index: 1,
              name: longModelName,
              window_start: '2026-12-02T10:14:00+08:00',
              window_end: '2026-12-02T10:15:00+08:00',
              sampled_at: '2026-12-02T10:15:00+08:00',
              memory_sampled_at: '2026-12-02T10:14:58+08:00',
              observed_seconds: 60,
              memory_used_bytes: '75161927680',
              memory_total_bytes: '103079215104',
              memory_used_percent: 72.9,
              gpu_core_utilization_percent: 78.4,
              gpu_bandwidth_utilization_percent: 64.0,
            },
            {
              gpu_id: '802',
              uuid: 'GPU-80000000-0000-0000-0000-000000000002',
              index: 2,
              name: longModelName,
              window_start: '2026-12-02T10:14:00+08:00',
              window_end: '2026-12-02T10:15:00+08:00',
              sampled_at: '2026-12-02T10:15:00+08:00',
              memory_sampled_at: '2026-12-02T10:14:58+08:00',
              observed_seconds: 60,
              memory_used_bytes: '97710505984',
              memory_total_bytes: '103079215104',
              memory_used_percent: 94.8,
              gpu_core_utilization_percent: 96.5,
              gpu_bandwidth_utilization_percent: 88.2,
            },
            {
              gpu_id: '803',
              uuid: 'GPU-80000000-0000-0000-0000-000000000003',
              index: 3,
              name: longModelName,
              window_start: '2026-12-02T10:14:00+08:00',
              window_end: '2026-12-02T10:15:00+08:00',
              sampled_at: '2026-12-02T10:15:00+08:00',
              memory_sampled_at: '2026-12-02T10:14:58+08:00',
              observed_seconds: 60,
              memory_used_bytes: '0',
              memory_total_bytes: '103079215104',
              memory_used_percent: 0,
              gpu_core_utilization_percent: 0,
              gpu_bandwidth_utilization_percent: 0,
            },
            {
              gpu_id: '804',
              uuid: 'GPU-80000000-0000-0000-0000-000000000004',
              index: 4,
              name: longModelName,
              window_start: '2026-12-02T10:14:00+08:00',
              window_end: '2026-12-02T10:15:00+08:00',
              sampled_at: '2026-12-02T10:15:00+08:00',
              memory_sampled_at: '2026-12-02T10:14:58+08:00',
              observed_seconds: 30,
              memory_used_bytes: '32212254720',
              memory_total_bytes: '103079215104',
              memory_used_percent: 31.3,
              gpu_core_utilization_percent: null,
              gpu_bandwidth_utilization_percent: null,
            },
            {
              gpu_id: '805',
              uuid: 'GPU-80000000-0000-0000-0000-000000000005',
              index: 5,
              name: longModelName,
              window_start: null,
              window_end: null,
              sampled_at: null,
              memory_sampled_at: null,
              observed_seconds: 0,
              memory_used_bytes: null,
              memory_total_bytes: '103079215104',
              memory_used_percent: null,
              gpu_core_utilization_percent: null,
              gpu_bandwidth_utilization_percent: null,
            },
            {
              gpu_id: '806',
              uuid: 'GPU-80000000-0000-0000-0000-000000000006',
              index: 6,
              name: longModelName,
              window_start: '2026-12-02T10:14:00+08:00',
              window_end: '2026-12-02T10:15:00+08:00',
              sampled_at: '2026-12-02T10:15:00+08:00',
              memory_sampled_at: '2026-12-02T10:14:58+08:00',
              observed_seconds: 60,
              memory_used_bytes: '21474836480',
              memory_total_bytes: '103079215104',
              memory_used_percent: 20.8,
              gpu_core_utilization_percent: 22.1,
              gpu_bandwidth_utilization_percent: 15.0,
            },
            {
              gpu_id: '807',
              uuid: 'GPU-80000000-0000-0000-0000-000000000007',
              index: 7,
              name: longModelName,
              window_start: '2026-12-02T10:14:00+08:00',
              window_end: '2026-12-02T10:15:00+08:00',
              sampled_at: '2026-12-02T10:15:00+08:00',
              memory_sampled_at: '2026-12-02T10:14:58+08:00',
              observed_seconds: 60,
              memory_used_bytes: '10737418240',
              memory_total_bytes: '103079215104',
              memory_used_percent: 10.4,
              gpu_core_utilization_percent: 11.5,
              gpu_bandwidth_utilization_percent: 8.4,
            },
          ],
        },
        {
          server_id: '81',
          display_name: 'offline-gpu-node',
          online: false,
          last_seen: '2026-12-01T22:00:00+08:00',
          cpu: null,
          memory: null,
          filesystems_sampled_at: null,
          filesystems: [],
          gpus: [
            {
              gpu_id: '810',
              uuid: 'GPU-81000000-0000-0000-0000-000000000000',
              index: 0,
              name: 'NVIDIA L40',
              window_start: '2026-12-01T21:58:00+08:00',
              window_end: '2026-12-01T21:59:00+08:00',
              sampled_at: '2026-12-01T21:59:00+08:00',
              memory_sampled_at: '2026-12-01T21:58:55+08:00',
              observed_seconds: 60,
              memory_used_bytes: '21474836480',
              memory_total_bytes: '48318382080',
              memory_used_percent: 44.4,
              gpu_core_utilization_percent: 33.3,
              gpu_bandwidth_utilization_percent: 19.2,
            },
          ],
        },
        {
          server_id: '82',
          display_name: 'cpu-only-node',
          online: true,
          last_seen: '2026-12-02T10:15:00+08:00',
          cpu: null,
          memory: null,
          filesystems_sampled_at: null,
          filesystems: [],
          gpus: [],
        },
      ],
    };

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url === '/api/v1/overview') {
        return jsonResponse(eightGpuPayload);
      }
      if (url.startsWith('/api/v1/servers')) {
        return jsonResponse({
          rows: eightGpuPayload.rows.map((r) => ({
            id: r.server_id,
            uuid: `00000000-0000-0000-0000-0000000000${r.server_id}`,
            display_name: r.display_name,
            last_seen: r.last_seen,
            online: r.online,
          })),
        });
      }
      if (url.startsWith('/api/v1/gpu/hosts')) {
        return jsonResponse({
          rows: [
            {
              server_id: '80',
              observed_card_hours: 192,
              occupied_card_hours: 120,
              occupancy_percent: 62.5,
            },
          ],
        });
      }
      if (url.startsWith('/api/v1/gpu/devices')) {
        return jsonResponse({
          rows: eightGpuPayload.rows[0].gpus.map((g) => ({
            server_id: '80',
            gpu_id: g.gpu_id,
            uuid: g.uuid,
            name: g.name,
            observed_card_hours: 24,
          })),
        });
      }
      return jsonResponse({ rows: [] });
    });

    const user = userEvent.setup();
    const wideView = renderOverview();

    // Top two GPU summary cards carry unified GPU accent wrapper & visible GPU badge
    const devicesSummary = await screen.findByTestId('overview-gpu-summary-devices');
    const occupancySummary = screen.getByTestId('overview-gpu-summary-occupancy');
    expect(devicesSummary).toHaveClass('icps-overview-gpu-kpi');
    expect(devicesSummary).toHaveAttribute('data-resource-kind', 'gpu');
    expect(within(devicesSummary).getByText('GPU')).toBeInTheDocument();
    expect(within(devicesSummary).getByText('8 卡')).toBeInTheDocument();

    expect(occupancySummary).toHaveClass('icps-overview-gpu-kpi');
    expect(occupancySummary).toHaveAttribute('data-resource-kind', 'gpu');
    expect(within(occupancySummary).getByText('GPU')).toBeInTheDocument();
    expect(within(occupancySummary).getByText('62.5%')).toBeInTheDocument();

    // Host resource cards stay concise neutral subboxes in a 3-column wide row
    const hostGrid = screen.getByTestId('overview-host-grid-80');
    expect(hostGrid).toHaveAttribute('data-host-columns', '3');
    expect(screen.getByTestId('overview-cpu-80')).toHaveClass('icps-overview-subbox');
    expect(screen.getByTestId('overview-memory-80')).toHaveClass('icps-overview-subbox');
    expect(screen.getByTestId('overview-disk-80')).toHaveClass('icps-overview-subbox');

    // Clear GPU grouping with GPU badge, 8-card count, and 2-column wide grid
    const gpuSection = screen.getByTestId('overview-gpus-80');
    expect(gpuSection).toHaveClass('icps-overview-gpu-section');
    expect(gpuSection).toHaveAttribute('data-resource-kind', 'gpu');
    expect(within(screen.getByTestId('overview-gpu-badge-80')).getByText('GPU')).toBeInTheDocument();
    expect(within(gpuSection).getByText('8 卡')).toBeInTheDocument();

    const gpuGrid = within(gpuSection).getByTestId('overview-gpu-grid-80');
    expect(gpuGrid).toHaveAttribute('data-gpu-columns', '2');
    expect(gpuGrid).not.toHaveClass('is-single-col');

    // All 8 GPU cards have prominent headers with index, wrappable long model name, and detail action
    for (let i = 0; i < 8; i += 1) {
      const card = within(gpuGrid).getByTestId(`overview-gpu-80-80${i}`);
      const head = within(card).getByTestId(`overview-gpu-head-80-80${i}`);
      expect(card).toHaveAttribute('data-resource-kind', 'gpu');
      expect(within(head).getByText(`GPU ${i}`)).toBeInTheDocument();
      expect(within(head).getByText(longModelName)).toHaveClass('icps-break-anywhere');
      expect(within(head).queryByText(`ID #80${i}`)).not.toBeInTheDocument();
      expect(within(head).getByRole('button', { name: '单卡详情' })).toBeInTheDocument();
    }

    // Warning (>=70%) & High (>=90%) alert classes are preserved on GPU metric readings
    const gpu1 = within(gpuGrid).getByTestId('overview-gpu-80-801');
    expect(
      within(gpu1).getByText('78.4%').closest('.icps-overview-gpu-metric-value'),
    ).toHaveClass('is-warn');
    const gpu2 = within(gpuGrid).getByTestId('overview-gpu-80-802');
    expect(
      within(gpu2).getByText('96.5%').closest('.icps-overview-gpu-metric-value'),
    ).toHaveClass('is-high');
    expect(within(gpu2).getByText('(94.8%)')).toHaveClass('is-high');

    // True zero GPU (GPU 3) shows 0 B and 0.0% with 3 active progressbars at 0
    const gpu3 = within(gpuGrid).getByTestId('overview-gpu-80-803');
    expect(gpu3).toHaveAttribute('data-gpu-telemetry', 'observed');
    expect(gpu3).not.toHaveClass('is-missing');
    expect(within(gpu3).getByText('0 B')).toBeInTheDocument();
    expect(within(gpu3).getAllByText('0.0%')).toHaveLength(2);
    expect(within(gpu3).getAllByRole('progressbar')).toHaveLength(3);

    // Completely missing GPU (GPU 5) shows missing styling & label, never 0.0% or progressbar
    const gpu5 = within(gpuGrid).getByTestId('overview-gpu-80-805');
    expect(gpu5).toHaveAttribute('data-gpu-telemetry', 'missing');
    expect(gpu5).toHaveClass('is-missing');
    expect(within(gpu5).getByText('缺测')).toBeInTheDocument();
    expect(within(gpu5).getByText('占用用户未采集')).toBeInTheDocument();
    expect(within(gpu5).queryByText('0.0%')).not.toBeInTheDocument();
    expect(within(gpu5).queryByRole('progressbar')).not.toBeInTheDocument();

    // Offline server GPU group & empty CPU-only GPU group carry distinct visual states
    expect(screen.getByTestId('overview-gpus-81')).toHaveClass('is-offline');
    expect(screen.getByTestId('overview-gpu-81-810')).toHaveClass('is-offline');
    expect(screen.getByTestId('overview-gpus-82')).toHaveClass('is-empty');
    expect(within(screen.getByTestId('overview-gpus-82')).getByText('未登记 GPU 设备')).toBeInTheDocument();

    // Clicking "单卡详情" on GPU 0 navigates to /gpu with server & gpu_id preserved
    const gpu0Head = screen.getByTestId('overview-gpu-head-80-800');
    await user.click(within(gpu0Head).getByRole('button', { name: '单卡详情' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'GPU 与显存监控' })).toBeInTheDocument();
    await waitFor(() => {
      expect(
        requestedUrls.some(
          (u) => u.startsWith('/api/v1/gpu/devices') && u.includes('server_id=80'),
        ),
      ).toBe(true);
    });
    wideView.unmount();

    // Narrow viewport (< 768px): host grid and 8-GPU grid both stack into single column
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

    renderOverview();
    await waitFor(() => {
      expect(screen.getByTestId('overview-host-grid-80')).toHaveAttribute('data-host-columns', '1');
      expect(screen.getByTestId('overview-host-grid-80')).toHaveClass('is-single-col');
      expect(screen.getByTestId('overview-gpu-grid-80')).toHaveAttribute('data-gpu-columns', '1');
      expect(screen.getByTestId('overview-gpu-grid-80')).toHaveClass('is-single-col');
    });
    expect(screen.getByTestId('overview-gpu-80-807')).toBeInTheDocument();
  });
});
