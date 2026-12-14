import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import * as echarts from 'echarts';
import { AppRoutes } from '../App';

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

function setupFullApiMock() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();

    if (url.startsWith('/api/v1/servers')) {
      return jsonResponse({
        rows: [
          {
            id: '1',
            uuid: '11111111-1111-1111-1111-111111111111',
            display_name: 'compute-a',
            last_seen: '2026-12-02T10:00:00+08:00',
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
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            display_name: 'compute-a',
            online: true,
            last_seen: '2026-12-02T10:00:00+08:00',
            cpu: {
              window_start: '2026-12-02T09:59:00+08:00',
              window_end: '2026-12-02T10:00:00+08:00',
              observed_seconds: 60,
              utilization_percent: 42.5,
            },
            memory: {
              sampled_at: '2026-12-02T10:00:00+08:00',
              used_bytes: '137438953472',
              total_bytes: '274877906944',
              used_percent: 50,
            },
            filesystems_sampled_at: '2026-12-02T10:00:00+08:00',
            filesystems: [
              {
                mountpoint: '/',
                source: '/dev/nvme0n1p2',
                filesystem_type: 'ext4',
                sampled_at: '2026-12-02T10:00:00+08:00',
                used_bytes: '107374182400',
                total_bytes: '536870912000',
                available_bytes: '429496729600',
                used_percent: 20,
              },
            ],
            gpus: [
              {
                gpu_id: '10',
                uuid: 'GPU-11112222-3333-4444-5555-666677778888',
                index: 0,
                name: 'NVIDIA L40',
                window_start: '2026-12-02T09:59:00+08:00',
                window_end: '2026-12-02T10:00:00+08:00',
                sampled_at: '2026-12-02T10:00:00+08:00',
                memory_sampled_at: '2026-12-02T10:00:00+08:00',
                observed_seconds: 60,
                memory_used_bytes: '21474836480',
                memory_total_bytes: '48318382080',
                memory_used_percent: 44.4,
                gpu_core_utilization_percent: 32.5,
                gpu_bandwidth_utilization_percent: 18,
              },
            ],
          },
          {
            server_id: '2',
            display_name: 'compute-b',
            online: false,
            last_seen: '2026-12-01T18:00:00+08:00',
            cpu: null,
            memory: null,
            filesystems_sampled_at: null,
            filesystems: [],
            gpus: [],
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/gpu/devices')) {
      const params = new URL(url, 'http://localhost').searchParams;
      if (params.get('offset') === '1') {
        return jsonResponse({
          rows: [{
            server_id: '2',
            gpu_id: '11',
            uuid: 'GPU-22223333-4444-5555-6666-777788889999',
            name: 'NVIDIA RTX 5090',
            observed_card_hours: 4,
            average_memory_used_bytes: 8_600_000_000,
            memory_used_observed_card_hours: 2,
          }],
        });
      }
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            gpu_id: '10',
            uuid: 'GPU-11112222-3333-4444-5555-666677778888',
            name: 'NVIDIA L40',
            memory_total_bytes: '48318382080',
            observed_card_hours: 10,
            occupied_card_hours: 6,
            idle_card_hours: 4,
            occupancy_percent: 60,
            idle_percent: 40,
            gpu_utilization_percent: 32.5,
            memory_utilization_percent: 18.0,
            encoder_utilization_percent: 0,
            decoder_utilization_percent: 0,
            average_memory_used_bytes: 21474836480,
            memory_used_observed_card_hours: 8,
            peak_memory_used_bytes: '42949672960',
          },
        ],
        coverage: [
          {
            start: '2026-11-26T00:00:00+08:00',
            end: '2026-12-03T00:00:00+08:00',
            source: 'hourly',
          },
        ],
        next_offset: 1,
      });
    }

    if (url.startsWith('/api/v1/gpu/hosts')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            bucket_start: '2026-12-02T00:00:00+08:00',
            granularity: '6h',
            observed_card_hours: 10,
            occupied_card_hours: 6,
            idle_card_hours: 4,
            occupancy_percent: 60,
            idle_percent: 40,
            gpu_utilization_percent: 32.5,
            memory_utilization_percent: 18.0,
            average_memory_used_bytes: 21474836480,
            memory_used_percent: 44.4,
            peak_memory_used_bytes: '42949672960',
          },
          {
            observed_card_hours: 1,
            bucket_start: '2026-12-02T12:00:00+08:00',
            granularity: '6h',
            average_memory_used_bytes: 0,
            memory_used_percent: 0,
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/gpu/users')) {
      if (new URL(url, 'http://localhost').searchParams.get('gpu_model') === 'NVIDIA RTX 5090') {
        return jsonResponse({
          rows: [{
            server_id: '2',
            uid: 1003,
            username: 'carol',
            occupied_card_hours: 1,
            memory_card_hours: 1,
            core_card_hours: 1,
            bandwidth_card_hours: 1,
            combined_card_hours: 1,
          }],
        });
      }
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            uid: 1001,
            username: 'alice',
            occupied_card_hours: 1,
            memory_card_hours: 0.75,
            core_card_hours: 0.4,
            bandwidth_card_hours: 0.4,
            combined_card_hours: 0.575,
          },
          {
            server_id: '1',
            uid: 1002,
            username: 'bob',
            occupied_card_hours: 1,
            memory_card_hours: 0.25,
            core_card_hours: 0.6,
            bandwidth_card_hours: 0.6,
            combined_card_hours: 0.425,
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/cpu/hosts')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            observed_seconds: 3600,
            utilization_percent: 42.5,
            idle_percent: 55.0,
            iowait_percent: 2.5,
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/cpu/users')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            uid: 1001,
            username: 'alice',
            core_hours: 0.5,
            user_ns: '1440000000000',
            system_ns: '360000000000',
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/memory/hosts')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            observed_seconds: 3600,
            average_total_bytes: 274877906944,
            average_used_bytes: 137438953472,
            peak_used_bytes: '171798691840',
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/memory/users')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            uid: 1001,
            username: 'alice',
            gib_hours: 12.5,
            swap_gib_hours: 0.25,
            peak_pss_bytes: '17179869184',
            peak_swap_pss_bytes: '536870912',
          },
        ],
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

describe('GPU, CPU, Memory, Disk, and Overview pages', () => {
  it('renders GPU device stats, 5:3:2 user equivalent card-hours (0.575 / 0.425), and omits process details', async () => {
    setupFullApiMock();
    renderAt('/gpu?tab=processes');

    expect(await screen.findByRole('region', { name: 'NVIDIA L40' })).toBeInTheDocument();
    expect(screen.queryByText(/暂未提供实时整卡快照接口/)).not.toBeInTheDocument();

    expect(await screen.findByText('0.575 卡·h')).toBeInTheDocument();
    expect(screen.getByText('0.425 卡·h')).toBeInTheDocument();
    expect(screen.queryByText('物理 GPU 设备统计表')).toBeNull();
    expect(screen.queryByText('GPU 型号 / ID')).toBeNull();

    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('tab', { name: '进程明细' })).toBeNull();
    expect(screen.queryByRole('button', { name: '查进程' })).toBeNull();
  });

  it('loads each GPU model across device pages and shows one chart and table per model', async () => {
    const fetchMock = setupFullApiMock();
    renderAt('/gpu?tab=users&preset=today');
    const l40 = await screen.findByRole('region', { name: 'NVIDIA L40' });
    const rtx = await screen.findByRole('region', { name: 'NVIDIA RTX 5090' });
    expect(await within(l40).findByText('alice (UID 1001)')).toBeInTheDocument();
    expect(await within(rtx).findByText('carol (UID 1003)')).toBeInTheDocument();
    expect(within(l40).queryByText('carol (UID 1003)')).toBeNull();
    expect(within(rtx).queryByText('alice (UID 1001)')).toBeNull();
    expect(within(l40).getByRole('columnheader', { name: '综合当量 (卡·h)' })).toBeInTheDocument();
    expect(within(l40).getByRole('columnheader', { name: '显存当量 (卡·h)' })).toBeInTheDocument();
    expect(within(l40).getByRole('columnheader', { name: '核心当量 (卡·h)' })).toBeInTheDocument();
    expect(within(l40).getByRole('columnheader', { name: '带宽当量 (卡·h)' })).toBeInTheDocument();
    for (const section of [l40, rtx]) {
      expect(within(section).getAllByTestId('trend-chart')).toHaveLength(1);
      expect(within(section).getAllByRole('table')).toHaveLength(1);
    }
    const l40Chart = within(l40).getByTestId('trend-chart');
    const rtxChart = within(rtx).getByTestId('trend-chart');
    expect(parseFloat(l40Chart.style.height) - parseFloat(rtxChart.style.height)).toBe(36);
    expect(screen.queryByText('用户当量趋势')).toBeNull();
    await userEvent.click(screen.getByRole('combobox', { name: '图表当量（可多选）' }));
    const coreOption = (await screen.findAllByText('核心当量 (卡·h)'))
      .find((element) => element.classList.contains('ant-select-item-option-content'));
    expect(coreOption).toBeDefined();
    await userEvent.click(coreOption!);
    expect(within(l40).getByRole('columnheader', { name: '综合当量 (卡·h)' })).toBeInTheDocument();
    expect(within(l40).getByRole('columnheader', { name: '显存当量 (卡·h)' })).toBeInTheDocument();
    expect(within(l40).getByRole('columnheader', { name: '核心当量 (卡·h)' })).toBeInTheDocument();
    expect(within(l40).getByRole('columnheader', { name: '带宽当量 (卡·h)' })).toBeInTheDocument();
    await waitFor(() => {
      expect(parseFloat(l40Chart.style.height) - parseFloat(rtxChart.style.height)).toBe(72);
    });
    const userQueries = fetchMock.mock.calls.map(([input]) => new URL(String(input), 'http://localhost'))
      .filter((url) => url.pathname === '/api/v1/gpu/users');
    expect(userQueries.map((url) => url.searchParams.get('gpu_model')).sort())
      .toEqual(['NVIDIA L40', 'NVIDIA RTX 5090']);
    expect(userQueries.every((url) =>
      url.searchParams.get('group_by') === 'total' && url.searchParams.get('preset') === 'today',
    )).toBe(true);
  });

  it('sums used VRAM in GB across device pages and plots capacity usage on the percent axis', async () => {
    setupFullApiMock();
    renderAt('/gpu');
    const cards = await screen.findAllByTestId('metric-card');
    expect(cards).toHaveLength(5);
    const vramCard = cards.find((card) => within(card).queryByText('总显存占用'));
    expect(vramCard).toBeDefined();
    expect(await within(vramCard!).findByText('30.07 GB')).toBeInTheDocument();
    await screen.findAllByTestId('trend-chart');
    const chartOptions = vi.mocked(echarts.init).mock.results.flatMap(({ value }) =>
      vi.mocked((value as echarts.ECharts).setOption).mock.calls.map(([option]) =>
        option as echarts.EChartsOption,
      ),
    );
    const option = chartOptions.find((candidate) => {
      const axis = candidate.yAxis as { name?: string } | undefined;
      return axis?.name === '%';
    });
    expect(option).toBeDefined();
    expect(option?.yAxis).toMatchObject({ name: '%', min: 0, max: 100 });
    expect(option?.series).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: '显存访问利用率 (%)', data: [18, null, null] }),
      expect.objectContaining({
        name: '显存容量占用率',
        data: [44.4, null, 0],
        connectNulls: false,
      }),
    ]));
  });

  it('renders CPU Core·h (0.500 Core·h) and explicitly flags missing cpu_count API field', async () => {
    const fetchMock = setupFullApiMock();
    renderAt('/cpu?tab=processes');

    await waitFor(() => {
      expect(screen.getAllByText('0.500 Core·h').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByText('API 未提供')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '查进程' })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/cpu/processes'))).toBe(false);
  });

  it('combines CPU and memory filters and preserves filters from old memory links', async () => {
    const fetchMock = setupFullApiMock();
    const user = userEvent.setup();
    renderAt('/memory?tab=processes&server=1&preset=30d');

    expect(await screen.findByRole('heading', { level: 1, name: 'CPU 与内存' })).toBeInTheDocument();
    expect(await screen.findByText('12.500 GiB·h')).toBeInTheDocument();
    const cpu = screen.getByRole('region', { name: 'CPU' });
    expect(within(cpu).getAllByText('0.500 Core·h').length).toBeGreaterThan(0);
    const filterBars = screen.getAllByTestId('global-filter-bar');
    expect(filterBars).toHaveLength(1);
    const requested = (resource: string, preset: string) => fetchMock.mock.calls.some(([url]) =>
      String(url).includes('/api/v1/' + resource + '/hosts?') &&
      String(url).includes('preset=' + preset) && String(url).includes('server_id=1'),
    );
    expect(requested('cpu', '30d')).toBe(true);
    expect(requested('memory', '30d')).toBe(true);
    const timePicker = within(filterBars[0]).getByRole('radiogroup', { name: '快捷时间' });
    await user.click(within(timePicker).getByText('近 90 天'));
    await waitFor(() => {
      expect(requested('cpu', '90d')).toBe(true);
      expect(requested('memory', '90d')).toBe(true);
    });
    expect(screen.queryByRole('tab', { name: '进程 PSS 明细' })).toBeNull();
    expect(screen.queryByRole('button', { name: '查进程' })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/cpu/processes'))).toBe(false);
  });

  it('renders filesystem and user usage sections together on the Disk page', async () => {
    setupFullApiMock();
    renderAt('/disk');

    expect(await screen.findByRole('heading', { level: 1, name: '磁盘' })).toBeInTheDocument();
    expect(await screen.findByTestId('disk-fs-server-1')).toBeInTheDocument();
    expect(screen.getByText('/dev/nvme0n1p2')).toBeInTheDocument();

    expect(await screen.findByText('/home/alice')).toBeInTheDocument();
    expect(screen.getByText('家目录统计值之和')).toBeInTheDocument();

    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('button', { name: '查历史' })).toBeNull();
  });

  it.each(['/', '/overview'])('renders Overview per-server snapshot cards when visiting %s', async (path) => {
    const fetchMock = setupFullApiMock();
    renderAt(path);

    expect(fetchMock.mock.calls.map(([url]) => url)).toContain('/api/v1/overview');
    expect(await screen.findByText('compute-a')).toBeInTheDocument();
    expect(screen.getByText('compute-b')).toBeInTheDocument();
    expect(screen.getByText('在线')).toBeInTheDocument();
    expect(screen.getByText('离线')).toBeInTheDocument();
    expect(screen.getByText('NVIDIA L40')).toBeInTheDocument();
    expect(screen.queryByText(/暂无统一实时快照总览接口/)).not.toBeInTheDocument();
  });
});
