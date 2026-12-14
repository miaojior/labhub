import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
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

const SERVERS_PAYLOAD = {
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
      last_seen: '2026-12-02T09:59:00+08:00',
      online: true,
    },
  ],
};

const SHARED_COVERAGE = [
  {
    start: '2026-11-26T00:00:00+08:00',
    end: '2026-12-03T00:00:00+08:00',
    source: 'hourly',
  },
];

function setupComputeMock(options?: {
  cpuCoverage?: typeof SHARED_COVERAGE;
  memoryCoverage?: typeof SHARED_COVERAGE;
  cpuNextOffset?: number;
  memoryNextOffset?: number;
  memoryHostStatus?: number;
  zeroMetrics?: boolean;
  missingMetrics?: boolean;
}) {
  const calledUrls: string[] = [];

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    calledUrls.push(url);

    if (url.startsWith('/api/v1/servers')) {
      return jsonResponse(SERVERS_PAYLOAD);
    }

    if (url.startsWith('/api/v1/users')) {
      return jsonResponse({
        rows: [
          { server_id: '1', uid: 1001, username: 'alice', default_selected: true },
          { server_id: '2', uid: 1002, username: 'bob', default_selected: true },
        ],
      });
    }

    if (url.startsWith('/api/v1/cpu/hosts?')) {
      if (url.includes('group_by=trend')) {
        return jsonResponse({
          rows: [
            {
              bucket_start: '2026-12-01T00:00:00+08:00',
              bucket_end: '2026-12-01T06:00:00+08:00',
              granularity: '6h',
              observed_seconds: 21600,
              utilization_percent: 40,
              idle_percent: 58,
              iowait_percent: 2,
            },
            // Intentionally skip 06:00-12:00 bucket to verify null gap
            {
              bucket_start: '2026-12-01T12:00:00+08:00',
              bucket_end: '2026-12-01T18:00:00+08:00',
              granularity: '6h',
              observed_seconds: 21600,
              utilization_percent: 65,
              idle_percent: 32,
              iowait_percent: 3,
            },
          ],
          coverage: options?.cpuCoverage ?? SHARED_COVERAGE,
        });
      }

      if (options?.missingMetrics) {
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              observed_seconds: 3600,
              utilization_percent: null,
              idle_percent: null,
              iowait_percent: null,
            },
          ],
        });
      }

      if (options?.zeroMetrics) {
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              observed_seconds: 3600,
              utilization_percent: 0,
              idle_percent: 100,
              iowait_percent: 0,
            },
          ],
        });
      }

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
        coverage: options?.cpuCoverage ?? SHARED_COVERAGE,
      });
    }

    if (url.startsWith('/api/v1/cpu/users?')) {
      const parsed = new URL(url, 'http://localhost');
      const offset = Number(parsed.searchParams.get('offset') ?? '0');
      if (parsed.searchParams.get('user_mode') === 'selected' && parsed.searchParams.getAll('uid').length === 0) {
        return jsonResponse({ rows: [], coverage: options?.cpuCoverage ?? SHARED_COVERAGE });
      }
      if (offset > 0) {
        return jsonResponse({
          rows: [
            {
              server_id: '2',
              uid: 1002,
              username: 'bob',
              core_hours: 1.25,
              user_ns: '3600000000000',
              system_ns: '900000000000',
            },
          ],
          coverage: options?.cpuCoverage ?? SHARED_COVERAGE,
        });
      }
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
        coverage: options?.cpuCoverage ?? SHARED_COVERAGE,
        next_offset: options?.cpuNextOffset,
      });
    }

    if (url.startsWith('/api/v1/memory/hosts?')) {
      if (options?.memoryHostStatus && options.memoryHostStatus >= 400) {
        return jsonResponse({ error: 'memory host timeout' }, options.memoryHostStatus);
      }

      if (url.includes('group_by=trend')) {
        return jsonResponse({
          rows: [
            {
              bucket_start: '2026-12-01T00:00:00+08:00',
              bucket_end: '2026-12-01T06:00:00+08:00',
              granularity: '6h',
              observed_seconds: 21600,
              average_total_bytes: 274877906944, // 256 GiB
              average_used_bytes: 137438953472, // 128 GiB
              average_swap_used_bytes: 1073741824, // 1 GiB
            },
            {
              bucket_start: '2026-12-01T12:00:00+08:00',
              bucket_end: '2026-12-01T18:00:00+08:00',
              granularity: '6h',
              observed_seconds: 21600,
              average_total_bytes: 274877906944,
              average_used_bytes: 171798691840, // 160 GiB
              average_swap_used_bytes: 2147483648, // 2 GiB
            },
          ],
          coverage: options?.memoryCoverage ?? SHARED_COVERAGE,
        });
      }

      if (options?.missingMetrics) {
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              observed_seconds: 3600,
              average_total_bytes: 68719476736,
              average_used_bytes: null,
              peak_used_bytes: null,
            },
          ],
        });
      }

      if (options?.zeroMetrics) {
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              observed_seconds: 3600,
              average_total_bytes: 68719476736, // 64 GiB
              average_used_bytes: 0,
              peak_used_bytes: '0',
            },
          ],
        });
      }

      return jsonResponse({
        rows: [
          {
            server_id: '1',
            observed_seconds: 3600,
            average_total_bytes: 274877906944, // 256 GiB
            average_used_bytes: 137438953472, // 128 GiB (50.0%)
            peak_used_bytes: '171798691840', // 160 GiB
            average_swap_used_bytes: 1073741824, // 1 GiB
          },
        ],
        coverage: options?.memoryCoverage ?? SHARED_COVERAGE,
      });
    }

    if (url.startsWith('/api/v1/memory/users?')) {
      const parsed = new URL(url, 'http://localhost');
      if (parsed.searchParams.get('user_mode') === 'selected' && parsed.searchParams.getAll('uid').length === 0) {
        return jsonResponse({ rows: [], coverage: options?.memoryCoverage ?? SHARED_COVERAGE });
      }
      if (url.includes('group_by=trend')) {
        return jsonResponse({
          rows: [
            {
              bucket_start: '2026-12-01T00:00:00+08:00',
              bucket_end: '2026-12-01T06:00:00+08:00',
              granularity: '6h',
              gib_hours: 6.25,
              swap_gib_hours: 0.125,
            },
          ],
        });
      }

      const offset = Number(parsed.searchParams.get('offset') ?? '0');
      if (offset > 0) {
        return jsonResponse({
          rows: [
            {
              server_id: '2',
              uid: 1003,
              username: 'carol',
              gib_hours: 24.5,
              swap_gib_hours: null,
              peak_pss_bytes: '34359738368', // 32 GiB
              peak_swap_pss_bytes: null,
            },
          ],
          coverage: options?.memoryCoverage ?? SHARED_COVERAGE,
        });
      }

      return jsonResponse({
        rows: [
          {
            server_id: '1',
            uid: 1001,
            username: 'alice',
            gib_hours: 12.5,
            swap_gib_hours: 0.25,
            peak_pss_bytes: '17179869184', // 16 GiB
            peak_swap_pss_bytes: '536870912', // 512 MiB
          },
        ],
        coverage: options?.memoryCoverage ?? SHARED_COVERAGE,
        next_offset: options?.memoryNextOffset,
      });
    }

    return jsonResponse({ rows: [] });
  });

  return { fetchMock, calledUrls };
}

describe('CPU & Memory redesigned comparative page (/cpu)', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('renders unified comparative bands, right-side time filter bar, deduplicated coverage, and all CPU/Memory readings', async () => {
    setupComputeMock();
    renderAt('/cpu');

    // Single GlobalFilterBar with resource filter on the left and time filter on the right
    const filterBar = await screen.findByTestId('global-filter-bar');
    const resourceGroup = within(filterBar).getByRole('group', { name: '资源筛选' });
    const timeGroup = within(filterBar).getByRole('group', { name: '时间筛选' });
    expect(resourceGroup.nextElementSibling).toBe(timeGroup);
    expect(within(timeGroup).getByRole('textbox', { name: '开始时间（北京时间）' })).toBeInTheDocument();
    expect(within(timeGroup).getByRole('textbox', { name: '结束时间（北京时间）' })).toBeInTheDocument();

    // Band 1: CPU and Memory summary cards sit side-by-side
    const summaryGrid = screen.getByTestId('compute-summary-grid');
    expect(summaryGrid).toHaveAttribute('data-columns', '2');

    const cpuRegion = within(summaryGrid).getByRole('region', { name: 'CPU' });
    const memoryRegion = within(summaryGrid).getByRole('region', { name: '内存' });

    await waitFor(() => {
      expect(within(cpuRegion).getByText('42.5%')).toBeInTheDocument();
      expect(within(cpuRegion).getByText('0.500 Core·h')).toBeInTheDocument();
      expect(within(cpuRegion).getByText('API 未提供')).toBeInTheDocument();
      expect(within(cpuRegion).getByText('idle 55.0%')).toBeInTheDocument();
      expect(within(cpuRegion).getByText('iowait 2.5%')).toBeInTheDocument();

      expect(within(memoryRegion).getByText('128.00 GiB / 256.00 GiB')).toBeInTheDocument();
      expect(within(memoryRegion).getByTestId('memory-host-avg-percent')).toHaveTextContent('50.0%');
      expect(within(memoryRegion).getByText('160.00 GiB')).toBeInTheDocument();
      expect(within(memoryRegion).getByText('12.50 GiB·h')).toBeInTheDocument();
      expect(within(memoryRegion).getByText('16.00 GiB')).toBeInTheDocument();
    });

    // Identical coverage segments between CPU and Memory are deduplicated into a single banner
    expect(screen.getAllByTestId('coverage-banner')).toHaveLength(1);

    // Band 2 & Band 3 comparative grids
    const hostTrendsGrid = screen.getByTestId('compute-host-trends-grid');
    expect(hostTrendsGrid).toHaveAttribute('data-columns', '2');
    expect(within(hostTrendsGrid).getByTestId('cpu-host-trend-panel')).toBeInTheDocument();
    expect(within(hostTrendsGrid).getByTestId('memory-host-trend-panel')).toBeInTheDocument();
    expect(within(hostTrendsGrid).getAllByText(/每 6 小时/)).toHaveLength(2);

    const userChartsGrid = screen.getByTestId('compute-user-charts-grid');
    expect(userChartsGrid).toHaveAttribute('data-columns', '2');
    expect(within(userChartsGrid).getByTestId('cpu-user-rank-panel')).toBeInTheDocument();
    expect(within(userChartsGrid).getByTestId('memory-user-trend-panel')).toBeInTheDocument();

    const userTablesGrid = screen.getByTestId('compute-user-tables-grid');
    expect(userTablesGrid).toHaveAttribute('data-columns', '2');
    expect(within(userTablesGrid).getByTestId('cpu-user-table-panel')).toBeInTheDocument();
    expect(within(userTablesGrid).getByTestId('memory-user-table-panel')).toBeInTheDocument();
    expect(within(userTablesGrid).getByText('12.500 GiB·h')).toBeInTheDocument();
  });

  it('switches layout cleanly across wide (>=1200px), medium (992-1199px), and narrow (<992px) viewports', async () => {
    setupComputeMock();

    // Wide viewport (>= 1200px default in test setup)
    const wide = renderAt('/cpu');
    await screen.findByText('42.5%');
    expect(screen.getByTestId('compute-summary-grid')).toHaveAttribute('data-columns', '2');
    expect(screen.getByTestId('compute-host-trends-grid')).toHaveAttribute('data-columns', '2');
    expect(screen.getByTestId('compute-user-charts-grid')).toHaveAttribute('data-columns', '2');
    expect(screen.getByTestId('compute-user-tables-grid')).toHaveAttribute('data-columns', '2');
    expect(screen.getByTestId('compute-user-tables-grid')).not.toHaveClass('is-single-col');
    wide.unmount();

    // Medium viewport (992px - 1199px): summary/charts remain 2-col, user tables stack to 1-col
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches:
          query.includes('min-width: 576px') ||
          query.includes('min-width: 768px') ||
          query.includes('min-width: 992px'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });

    const medium = renderAt('/cpu');
    await waitFor(() => {
      expect(screen.getByTestId('compute-summary-grid')).toHaveAttribute('data-columns', '2');
      expect(screen.getByTestId('compute-host-trends-grid')).toHaveAttribute('data-columns', '2');
      expect(screen.getByTestId('compute-user-charts-grid')).toHaveAttribute('data-columns', '2');
      expect(screen.getByTestId('compute-user-tables-grid')).toHaveAttribute('data-columns', '1');
      expect(screen.getByTestId('compute-user-tables-grid')).toHaveClass('is-single-col');
    });
    medium.unmount();

    // Narrow viewport (< 992px): all bands wrap to single column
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

    renderAt('/cpu');
    await waitFor(() => {
      expect(screen.getByTestId('compute-summary-grid')).toHaveAttribute('data-columns', '1');
      expect(screen.getByTestId('compute-summary-grid')).toHaveClass('is-single-col');
      expect(screen.getByTestId('compute-host-trends-grid')).toHaveAttribute('data-columns', '1');
      expect(screen.getByTestId('compute-user-charts-grid')).toHaveAttribute('data-columns', '1');
      expect(screen.getByTestId('compute-user-tables-grid')).toHaveAttribute('data-columns', '1');
    });
  });

  it('keeps CPU and Memory user table pagination independent and resets both when shared filters change', async () => {
    const { calledUrls } = setupComputeMock({ cpuNextOffset: 200, memoryNextOffset: 200 });
    const user = userEvent.setup();

    renderAt('/cpu');

    const cpuTablePanel = await screen.findByTestId('cpu-user-table-panel');
    const memoryTablePanel = screen.getByTestId('memory-user-table-panel');

    await waitFor(() => {
      expect(within(cpuTablePanel).getByText('alice (UID 1001)')).toBeInTheDocument();
      expect(within(memoryTablePanel).getByText('alice (UID 1001)')).toBeInTheDocument();
    });

    const memoryUserCallsBeforeCpuPage = calledUrls.filter((u) =>
      u.startsWith('/api/v1/memory/users?'),
    ).length;

    // Advance CPU pagination only
    const cpuNextBtn = within(screen.getByTestId('cpu-pagination')).getByRole('button', {
      name: /下一页/,
    });
    await user.click(cpuNextBtn);

    await waitFor(() => {
      expect(within(cpuTablePanel).getByText('bob (UID 1002)')).toBeInTheDocument();
    });
    expect(within(memoryTablePanel).getByText('alice (UID 1001)')).toBeInTheDocument();
    expect(
      calledUrls.some((u) => u.startsWith('/api/v1/cpu/users?') && u.includes('offset=200')),
    ).toBe(true);
    expect(
      calledUrls.filter((u) => u.startsWith('/api/v1/memory/users?')).length,
    ).toBe(memoryUserCallsBeforeCpuPage);

    // Advance Memory pagination only -> must NOT refetch CPU users or Memory user trend
    const cpuUserCallsBeforeMemPage = calledUrls.filter((u) =>
      u.startsWith('/api/v1/cpu/users?'),
    ).length;
    const memTrendCallsBeforeMemPage = calledUrls.filter(
      (u) => u.startsWith('/api/v1/memory/users?') && u.includes('group_by=trend'),
    ).length;

    const memNextBtn = within(screen.getByTestId('memory-pagination')).getByRole('button', {
      name: /下一页/,
    });
    await user.click(memNextBtn);

    await waitFor(() => {
      expect(within(memoryTablePanel).getByText('carol (UID 1003)')).toBeInTheDocument();
    });
    expect(within(cpuTablePanel).getByText('bob (UID 1002)')).toBeInTheDocument();
    expect(
      calledUrls.some((u) => u.startsWith('/api/v1/memory/users?') && u.includes('offset=200')),
    ).toBe(true);
    expect(calledUrls.filter((u) => u.startsWith('/api/v1/cpu/users?')).length).toBe(
      cpuUserCallsBeforeMemPage,
    );
    expect(
      calledUrls.filter(
        (u) => u.startsWith('/api/v1/memory/users?') && u.includes('group_by=trend'),
      ).length,
    ).toBe(memTrendCallsBeforeMemPage);

    // Changing shared time preset resets BOTH CPU and Memory pagination immediately to offset=0
    const callCountBeforeFilter = calledUrls.length;
    const timePicker = within(screen.getByTestId('global-filter-bar')).getByRole('radiogroup', {
      name: '快捷时间',
    });
    await user.click(within(timePicker).getByText('今天'));

    await waitFor(() => {
      const afterUrls = calledUrls.slice(callCountBeforeFilter);
      expect(
        afterUrls.some(
          (u) => u.startsWith('/api/v1/cpu/users?') && u.includes('preset=today') && u.includes('offset=0'),
        ),
      ).toBe(true);
      expect(
        afterUrls.some(
          (u) => u.startsWith('/api/v1/memory/users?') && u.includes('preset=today') && u.includes('offset=0'),
        ),
      ).toBe(true);
    });

    const afterUrls = calledUrls.slice(callCountBeforeFilter);
    expect(afterUrls.some((u) => u.includes('offset=200'))).toBe(false);
  });

  it('supports trend chart click drill-down and preserves null gaps with connectNulls: false', async () => {
    const chartClickMap = new Map<HTMLElement, (params: { name: string; dataIndex: number }) => void>();
    const chartOptionMap = new Map<HTMLElement, Record<string, unknown>>();

    vi.mocked(echarts.init).mockImplementation((dom?: HTMLElement | null) => {
      const el = dom as HTMLElement;
      return {
        setOption: vi.fn((opt: Record<string, unknown>) => {
          chartOptionMap.set(el, opt);
        }),
        resize: vi.fn(),
        dispose: vi.fn(),
        on: vi.fn((event: string, cb: (params: { name: string; dataIndex: number }) => void) => {
          if (event === 'click') {
            chartClickMap.set(el, cb);
          }
        }),
        off: vi.fn(),
      } as unknown as echarts.ECharts;
    });

    const { calledUrls } = setupComputeMock();
    renderAt('/cpu?preset=all');

    await screen.findByText('42.5%');
    const cpuTrendPanel = screen.getByTestId('cpu-host-trend-panel');
    const memoryTrendPanel = screen.getByTestId('memory-host-trend-panel');

    await waitFor(() => {
      const cpuChartEl = within(cpuTrendPanel).getByTestId('trend-chart');
      const memChartEl = within(memoryTrendPanel).getByTestId('trend-chart');
      expect(chartOptionMap.has(cpuChartEl)).toBe(true);
      expect(chartClickMap.has(cpuChartEl)).toBe(true);
      expect(chartOptionMap.has(memChartEl)).toBe(true);
      expect(chartClickMap.has(memChartEl)).toBe(true);
    });

    // Verify CPU host trend series has connectNulls: false and inserts null for missing 06:00 bucket
    const cpuChartEl = within(cpuTrendPanel).getByTestId('trend-chart');
    const cpuTrendOpt = chartOptionMap.get(cpuChartEl);
    expect(cpuTrendOpt).toBeDefined();
    const cpuSeries0 = (cpuTrendOpt?.series as Array<{ connectNulls?: boolean; data?: unknown[] }>)[0];
    expect(cpuSeries0.connectNulls).toBe(false);
    expect(cpuSeries0.data).toEqual([40, null, 65]);

    // Verify Memory host trend series also preserves null gap with connectNulls: false
    const memChartEl = within(memoryTrendPanel).getByTestId('trend-chart');
    const memTrendOpt = chartOptionMap.get(memChartEl);
    expect(memTrendOpt).toBeDefined();
    const memSeries0 = (memTrendOpt?.series as Array<{ connectNulls?: boolean; data?: unknown[] }>)[0];
    expect(memSeries0.connectNulls).toBe(false);
    expect(memSeries0.data).toEqual([128, null, 160]);

    // Trigger click drill-down on the first bucket (2026-12-01 00:00 ~ 06:00) of Host CPU Trend
    const countBeforeDrill = calledUrls.length;
    await act(async () => {
      chartClickMap.get(cpuChartEl)?.({ name: '12-01 00:00', dataIndex: 0 });
    });

    await waitFor(() => {
      const drillUrls = calledUrls.slice(countBeforeDrill);
      expect(
        drillUrls.some(
          (u) =>
            u.startsWith('/api/v1/cpu/hosts?') &&
            u.includes('start=2026-12-01T00%3A00%3A00%2B08%3A00') &&
            u.includes('end=2026-12-01T06%3A00%3A00%2B08%3A00') &&
            !u.includes('preset='),
        ),
      ).toBe(true);
      expect(
        drillUrls.some(
          (u) =>
            u.startsWith('/api/v1/memory/hosts?') &&
            u.includes('start=2026-12-01T00%3A00%3A00%2B08%3A00') &&
            u.includes('end=2026-12-01T06%3A00%3A00%2B08%3A00') &&
            !u.includes('preset='),
        ),
      ).toBe(true);
    });

    expect(screen.getByText('自定义')).toBeInTheDocument();
  });

  it('applies user clear and manual refresh across both CPU and Memory without redundant host calls on user-only changes', async () => {
    const { calledUrls } = setupComputeMock();
    const user = userEvent.setup();
    renderAt('/cpu');

    await screen.findByText('42.5%');
    const hostCallsBeforeClear = calledUrls.filter(
      (u) => u.startsWith('/api/v1/cpu/hosts?') || u.startsWith('/api/v1/memory/hosts?'),
    ).length;
    const countBeforeClear = calledUrls.length;

    await user.click(screen.getByRole('button', { name: '清空' }));

    await waitFor(() => {
      const afterClear = calledUrls.slice(countBeforeClear);
      expect(
        afterClear.some(
          (u) =>
            u.startsWith('/api/v1/cpu/users?') &&
            u.includes('user_mode=selected') &&
            !u.includes('uid='),
        ),
      ).toBe(true);
      expect(
        afterClear.some(
          (u) =>
            u.startsWith('/api/v1/memory/users?') &&
            u.includes('user_mode=selected') &&
            !u.includes('uid='),
        ),
      ).toBe(true);
    });

    // User-only filter change must not redundantly re-query host endpoints
    const hostCallsAfterClear = calledUrls.filter(
      (u) => u.startsWith('/api/v1/cpu/hosts?') || u.startsWith('/api/v1/memory/hosts?'),
    ).length;
    expect(hostCallsAfterClear).toBe(hostCallsBeforeClear);

    // Manual refresh triggers fresh requests for both CPU and Memory hosts and users
    const countBeforeRefresh = calledUrls.length;
    await user.click(screen.getByRole('button', { name: /刷新/ }));
    await waitFor(() => {
      const afterRefresh = calledUrls.slice(countBeforeRefresh);
      expect(afterRefresh.some((u) => u.startsWith('/api/v1/cpu/hosts?'))).toBe(true);
      expect(afterRefresh.some((u) => u.startsWith('/api/v1/cpu/users?'))).toBe(true);
      expect(afterRefresh.some((u) => u.startsWith('/api/v1/memory/hosts?'))).toBe(true);
      expect(afterRefresh.some((u) => u.startsWith('/api/v1/memory/users?'))).toBe(true);
    });
  });

  it('redirects old /memory links with server, preset, and uid filters to /cpu', async () => {
    const { calledUrls } = setupComputeMock();
    renderAt('/memory?server=2&preset=30d&uid=1002&tab=processes');

    expect(await screen.findByRole('heading', { level: 1, name: 'CPU 与内存' })).toBeInTheDocument();
    await waitFor(() => {
      expect(
        calledUrls.some(
          (u) =>
            u.startsWith('/api/v1/cpu/users?') &&
            u.includes('server_id=2') &&
            u.includes('preset=30d') &&
            u.includes('user_mode=selected') &&
            u.includes('uid=1002'),
        ),
      ).toBe(true);
      expect(
        calledUrls.some(
          (u) =>
            u.startsWith('/api/v1/memory/users?') &&
            u.includes('server_id=2') &&
            u.includes('preset=30d') &&
            u.includes('user_mode=selected') &&
            u.includes('uid=1002'),
        ),
      ).toBe(true);
    });
    expect(calledUrls.some((u) => u.includes('/api/v1/cpu/processes'))).toBe(false);
  });

  it('distinguishes valid zero from missing values and isolates partial host API failures', async () => {
    // 1. Valid zero values render 0.0% / 0 B with progressbars at 0
    setupComputeMock({ zeroMetrics: true });
    const zeroView = renderAt('/cpu');
    const zeroCpuHero = await screen.findByTestId('cpu-host-hero');
    const zeroMemHero = screen.getByTestId('memory-host-hero');
    await waitFor(() => {
      expect(within(zeroCpuHero).getByText('0.0%')).toBeInTheDocument();
      expect(within(zeroCpuHero).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
      expect(within(zeroMemHero).getByText('0 B / 64.00 GiB')).toBeInTheDocument();
      expect(within(zeroMemHero).getByText('0.0%')).toBeInTheDocument();
      expect(within(zeroMemHero).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    });
    zeroView.unmount();

    // 2. Missing values render "—" without 0.0% and without progressbar role
    vi.restoreAllMocks();
    setupComputeMock({ missingMetrics: true });
    const missingView = renderAt('/cpu');
    const missingCpuHero = await screen.findByTestId('cpu-host-hero');
    const missingMemHero = screen.getByTestId('memory-host-hero');
    await waitFor(() => {
      expect(within(missingCpuHero).getByText('—')).toBeInTheDocument();
      expect(within(missingCpuHero).queryByText('0.0%')).not.toBeInTheDocument();
      expect(within(missingCpuHero).queryByRole('progressbar')).not.toBeInTheDocument();

      expect(within(missingMemHero).queryByText('0.0%')).not.toBeInTheDocument();
      expect(within(missingMemHero).queryByRole('progressbar')).not.toBeInTheDocument();
    });
    missingView.unmount();

    // 3. Partial Memory host failure preserves CPU panels and Memory user table
    vi.restoreAllMocks();
    setupComputeMock({ memoryHostStatus: 503 });
    renderAt('/cpu');
    await waitFor(() => {
      expect(screen.getByText('加载整机内存统计失败')).toBeInTheDocument();
      expect(screen.getByText('42.5%')).toBeInTheDocument();
      expect(screen.getByText('12.500 GiB·h')).toBeInTheDocument();
    });
  });

  it('shows separate labeled coverage banners when CPU and Memory coverages differ', async () => {
    setupComputeMock({
      cpuCoverage: [
        { start: '2026-11-26T00:00:00+08:00', end: '2026-12-03T00:00:00+08:00', source: 'hourly' },
      ],
      memoryCoverage: [
        { start: '2026-11-26T00:00:00+08:00', end: '2026-11-28T00:00:00+08:00', source: 'unavailable' },
        { start: '2026-11-28T00:00:00+08:00', end: '2026-12-03T00:00:00+08:00', source: 'hourly' },
      ],
    });
    renderAt('/cpu');

    await waitFor(() => {
      const banners = screen.getAllByTestId('coverage-banner');
      expect(banners).toHaveLength(2);
      expect(screen.getByText('口径：CPU')).toBeInTheDocument();
      expect(screen.getByText('口径：内存')).toBeInTheDocument();
    });
  });
});
