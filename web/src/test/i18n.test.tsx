import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import * as echarts from 'echarts';
import { AppRoutes } from '../App';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  formatErrorMessage,
  normalizeGroupName,
  readStoredLocale,
  translate,
} from '../i18n';
import { enUSMessages } from '../i18n/enUS';
import { zhCNMessages } from '../i18n/zhCN';
import { ApiError } from '../api/client';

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

function setupMockApi(options?: {
  failNetwork?: boolean;
  failConfiguration?: boolean;
  groupName?: string;
}) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();

    if (url === '/labhub-config.json') {
      if (options?.failConfiguration) return new Response('Not found', { status: 404 });
      return jsonResponse({ groupName: options?.groupName ?? 'Example' });
    }

    if (url.startsWith('/api/v1/servers')) {
      return jsonResponse({
        rows: [
          {
            id: '1',
            uuid: '11111111-1111-1111-1111-111111111111',
            display_name: 'compute-a',
            last_seen: '2026-12-03T10:00:00+08:00',
            online: true,
          },
          {
            id: '2',
            uuid: '22222222-2222-2222-2222-222222222222',
            display_name: 'compute-b',
            last_seen: '2026-12-02T18:00:00+08:00',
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
            last_seen: '2026-12-03T10:00:00+08:00',
            cpu: {
              window_start: '2026-12-03T09:59:00+08:00',
              window_end: '2026-12-03T10:00:00+08:00',
              observed_seconds: 60,
              utilization_percent: 42.5,
            },
            memory: {
              sampled_at: '2026-12-03T10:00:00+08:00',
              used_bytes: '137438953472',
              total_bytes: '274877906944',
              used_percent: 50,
            },
            filesystems_sampled_at: '2026-12-03T10:00:00+08:00',
            filesystems: [
              {
                mountpoint: '/',
                source: '/dev/nvme0n1p2',
                filesystem_type: 'ext4',
                sampled_at: '2026-12-03T10:00:00+08:00',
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
                window_start: '2026-12-03T09:59:00+08:00',
                window_end: '2026-12-03T10:00:00+08:00',
                sampled_at: '2026-12-03T10:00:00+08:00',
                memory_sampled_at: '2026-12-03T10:00:00+08:00',
                observed_seconds: 60,
                memory_used_bytes: '21474836480',
                memory_total_bytes: '48318382080',
                memory_used_percent: 44.4,
                gpu_core_utilization_percent: 32.5,
                gpu_bandwidth_utilization_percent: 18,
                occupants: {
                  complete: false,
                  users: [
                    { uid: 1001, username: 'alice', memory_used_bytes: '16106127360' },
                    { uid: 1002, username: null, memory_used_bytes: null },
                  ],
                },
              },
              {
                gpu_id: '11',
                uuid: 'GPU-aaaa1111-2222-3333-4444-555566667777',
                index: 1,
                name: 'NVIDIA L40',
                window_start: '2026-12-03T09:59:00+08:00',
                window_end: '2026-12-03T10:00:00+08:00',
                sampled_at: '2026-12-03T10:00:00+08:00',
                memory_sampled_at: '2026-12-03T10:00:00+08:00',
                observed_seconds: 60,
                memory_used_bytes: '0',
                memory_total_bytes: '48318382080',
                memory_used_percent: 0,
                gpu_core_utilization_percent: 0,
                gpu_bandwidth_utilization_percent: 0,
                occupants: {
                  complete: true,
                  users: [],
                },
              },
              {
                gpu_id: '12',
                uuid: 'GPU-bbbb1111-2222-3333-4444-555566667777',
                index: 2,
                name: 'NVIDIA L40',
                window_start: null,
                window_end: null,
                sampled_at: null,
                memory_sampled_at: null,
                observed_seconds: 0,
                memory_used_bytes: null,
                memory_total_bytes: '48318382080',
                memory_used_percent: null,
                gpu_core_utilization_percent: null,
                gpu_bandwidth_utilization_percent: null,
                occupants: null,
              },
            ],
          },
          {
            server_id: '2',
            display_name: 'compute-b',
            online: false,
            last_seen: '2026-12-02T18:00:00+08:00',
            cpu: null,
            memory: null,
            filesystems_sampled_at: null,
            filesystems: [],
            gpus: [
              {
                gpu_id: '20',
                uuid: 'GPU-cccc1111-2222-3333-4444-555566667777',
                index: 0,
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
                occupants: null,
              },
            ],
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/users')) {
      return jsonResponse({
        rows: [
          { server_id: '1', uid: 1001, username: 'alice', default_selected: true },
          { server_id: '1', uid: 0, username: 'root', default_selected: true },
        ],
      });
    }

    if (url.startsWith('/api/v1/network')) {
      if (options?.failNetwork) {
        return new Response('Internal Server Error', { status: 500 });
      }
      if (url.includes('group_by=trend')) {
        return jsonResponse({
          rows: [
            {
              bucket_start: '2026-12-03T08:00:00+08:00',
              bucket_end: '2026-12-03T09:00:00+08:00',
              granularity: 'hour',
              ipv4_down_bytes: '1073741824',
              ipv4_up_bytes: '536870912',
              ipv6_down_bytes: '0',
              ipv6_up_bytes: '0',
              unknown_down_bytes: '0',
              unknown_up_bytes: '0',
            },
          ],
        });
      }
      const isSecondPage = url.includes('offset=200');
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            uid: isSecondPage ? 1002 : 1001,
            username: isSecondPage ? 'bob' : 'alice',
            ipv4_down_bytes: '2147483648',
            ipv4_up_bytes: '1073741824',
            ipv6_down_bytes: '0',
            ipv6_up_bytes: '0',
            unknown_down_bytes: '0',
            unknown_up_bytes: '0',
          },
        ],
        next_offset: isSecondPage ? undefined : 200,
        coverage: [
          {
            source: 'detail',
            start: '2026-12-01T00:00:00+08:00',
            end: '2026-12-03T00:00:00+08:00',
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
            memory_total_bytes: '48318382080',
            observed_card_hours: 12,
            occupied_card_hours: 6,
            idle_card_hours: 6,
            occupancy_percent: 50,
            idle_percent: 50,
            gpu_utilization_percent: 40,
            memory_utilization_percent: 20,
            encoder_utilization_percent: 0,
            decoder_utilization_percent: 0,
            average_memory_used_bytes: 21474836480,
            peak_memory_used_bytes: '25769803776',
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/gpu/hosts')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            bucket_start: '2026-12-03T08:00:00+08:00',
            bucket_end: '2026-12-03T09:00:00+08:00',
            granularity: 'hour',
            observed_card_hours: 1,
            occupied_card_hours: 0.5,
            occupancy_percent: 50,
            gpu_utilization_percent: 40,
            memory_utilization_percent: 20,
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/gpu/users')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            uid: 1001,
            username: 'alice',
            combined_card_hours: 3.5,
            memory_card_hours: 4.0,
            core_card_hours: 3.0,
            bandwidth_card_hours: 2.5,
            occupied_card_hours: 5.0,
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/cpu/hosts')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            bucket_start: '2026-12-03T08:00:00+08:00',
            bucket_end: '2026-12-03T09:00:00+08:00',
            granularity: 'hour',
            observed_seconds: 3600,
            utilization_percent: 35,
            idle_percent: 60,
            iowait_percent: 5,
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
            user_ns: '3600000000000',
            system_ns: '900000000000',
            core_hours: 1.25,
          },
        ],
      });
    }

    if (url.startsWith('/api/v1/memory/hosts')) {
      return jsonResponse({
        rows: [
          {
            server_id: '1',
            bucket_start: '2026-12-03T08:00:00+08:00',
            bucket_end: '2026-12-03T09:00:00+08:00',
            granularity: 'hour',
            average_used_bytes: 68719476736,
            average_total_bytes: 274877906944,
            average_swap_used_bytes: 0,
            peak_used_bytes: '85899345920',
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
            bucket_start: '2026-12-03T08:00:00+08:00',
            bucket_end: '2026-12-03T09:00:00+08:00',
            granularity: 'hour',
            gib_hours: 12.5,
            peak_pss_bytes: '10737418240',
            swap_gib_hours: null,
            peak_swap_pss_bytes: null,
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
            home_path: '/home/alice',
            used_bytes: '53687091200',
            timestamp: '2026-12-03T10:00:00+08:00',
          },
        ],
      });
    }

    return jsonResponse({ rows: [] });
  });
}

describe('WebUI i18n (zh-CN / en-US)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.lang = 'zh-CN';
    document.title = '';
  });

  it('loads the editable group name into Chinese and English LabHub branding', async () => {
    const user = userEvent.setup();
    setupMockApi({ groupName: 'Vision Group' });
    renderAt('/overview');

    await waitFor(() => {
      expect(screen.getByText('Vision Group 信息中心')).toBeInTheDocument();
    });
    expect(document.title).toBe('集群总览 - Vision Group 信息中心');

    await user.click(within(screen.getByTestId('language-switcher')).getByText('English'));
    await waitFor(() => {
      expect(screen.getByText('Vision Group LabHub')).toBeInTheDocument();
    });
    expect(document.title).toBe('Cluster Overview - Vision Group LabHub');
  });

  it('keeps the monitoring page available if the runtime group-name config cannot be loaded', async () => {
    setupMockApi({ failConfiguration: true });
    renderAt('/overview');

    expect(await screen.findByRole('heading', { name: '集群总览' })).toBeInTheDocument();
    expect(screen.getByText('Example 信息中心')).toBeInTheDocument();
    expect(document.title).toBe('集群总览 - Example 信息中心');
  });

  it('switches between Server Status and the embedded Wiki without leaving LabHub', async () => {
    const user = userEvent.setup();
    setupMockApi();
    renderAt('/overview');

    await user.click(screen.getByRole('button', { name: '知识库' }));
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/wiki/');
    expect(screen.getByTitle('Example 知识库')).toHaveAttribute('src', '/wiki/docs/');
    expect(document.title).toBe('课题组知识库 - Example 信息中心');

    await user.click(screen.getByRole('button', { name: '服务器状态' }));
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/overview');
    expect(await screen.findByRole('heading', { name: '集群总览' })).toBeInTheDocument();
  });

  it('uses Example when the editable group name is invalid', () => {
    expect(normalizeGroupName('  ')).toBe('Example');
    expect(normalizeGroupName(123)).toBe('Example');
    expect(normalizeGroupName('A'.repeat(41))).toBe('Example');
    expect(normalizeGroupName('  Vision  ')).toBe('Vision');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    document.documentElement.lang = 'zh-CN';
  });

  it('keeps zh-CN and en-US message keys and interpolation placeholders in exact parity', () => {
    const zhKeys = Object.keys(zhCNMessages).sort();
    const enKeys = Object.keys(enUSMessages).sort();
    expect(enKeys).toEqual(zhKeys);

    const extractParams = (template: string) => {
      const names = new Set<string>();
      for (const m of template.matchAll(/\{(\w+)(?:,\s*plural,[^}]+)?\}/g)) {
        names.add(m[1]);
      }
      return Array.from(names).sort();
    };

    for (const key of zhKeys as Array<keyof typeof zhCNMessages>) {
      expect(enUSMessages[key].trim().length, `empty en-US value for ${key}`).toBeGreaterThan(0);
      expect(zhCNMessages[key].trim().length, `empty zh-CN value for ${key}`).toBeGreaterThan(0);
      expect(extractParams(enUSMessages[key]), `param mismatch for ${key}`).toEqual(
        extractParams(zhCNMessages[key]),
      );
    }

    // Verify English singular/plural formatting
    expect(translate('en-US', 'units.serverCount', { count: 1 })).toBe('1 server');
    expect(translate('en-US', 'units.serverCount', { count: 3 })).toBe('3 servers');
    expect(translate('en-US', 'units.gpuCount', { count: 1 })).toBe('1 GPU');
    expect(translate('en-US', 'units.gpuCount', { count: 8 })).toBe('8 GPUs');
  });

  it('falls back to zh-CN when localStorage has invalid value or throws, and still allows switching', async () => {
    const user = userEvent.setup();
    setupMockApi();

    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'fr-FR');
    expect(readStoredLocale()).toBe(DEFAULT_LOCALE);

    // Simulate unavailable localStorage throwing SecurityError
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('Storage disabled');
    });
    const setSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('Storage disabled');
    });
    expect(readStoredLocale()).toBe('zh-CN');

    renderAt('/overview');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '集群总览' })).toBeInTheDocument();
    });
    expect(document.documentElement.lang).toBe('zh-CN');

    const switcher = screen.getByTestId('language-switcher');
    await user.click(within(switcher).getByText('English'));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Cluster Overview' })).toBeInTheDocument();
    });
    expect(document.documentElement.lang).toBe('en-US');

    getSpy.mockRestore();
    setSpy.mockRestore();
  });

  it('defaults to zh-CN, switches to en-US and back, updates lang/title, persists across reload, and preserves route, filters, drafts, pagination without refetching', async () => {
    const user = userEvent.setup();
    const fetchSpy = setupMockApi();

    const firstMount = renderAt('/network?server=1&preset=30d&scope=reserved');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '网络流量使用' })).toBeInTheDocument();
    });
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toBe('网络流量使用 - Example 信息中心');

    // Edit start time draft (leave an in-progress invalid draft to verify it is preserved on switch!)
    const startInput = screen.getByLabelText('开始时间（北京时间）') as HTMLInputElement;
    await user.clear(startInput);
    await user.type(startInput, '2026-12-01 09:3');
    expect(screen.getByText('请同时填写有效的开始时间和结束时间（北京时间）')).toBeInTheDocument();

    // Advance pagination to page 2
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /下一页/ })).not.toBeDisabled();
    });
    await user.click(screen.getByRole('button', { name: /下一页/ }));
    await waitFor(() => {
      expect(screen.getByText('bob (UID 1002)')).toBeInTheDocument();
    });

    const fetchCountBeforeSwitch = fetchSpy.mock.calls.length;

    // Switch to English via keyboard-operable radio group
    const switcher = screen.getByTestId('language-switcher');
    const zhRadio = within(switcher).getByRole('radio', { name: '简体中文' });
    zhRadio.focus();
    expect(zhRadio).toHaveFocus();
    await user.keyboard('{ArrowRight}');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Network Traffic Usage' })).toBeInTheDocument();
    });
    expect(document.documentElement.lang).toBe('en-US');
    expect(document.title).toBe('Network Traffic Usage - Example LabHub');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');

    // Route, URL params, edited draft text, validation error (re-localized!), and page 2 row preserved
    expect(screen.getByTestId('location-probe')).toHaveTextContent(
      '/network?server=1&preset=30d&scope=reserved',
    );
    expect((screen.getByLabelText('Start time (Beijing Time)') as HTMLInputElement).value).toBe(
      '2026-12-01 09:3',
    );
    expect(
      screen.getByText('Please enter valid start and end times (Beijing time)'),
    ).toBeInTheDocument();
    expect(screen.getByText('bob (UID 1002)')).toBeInTheDocument();

    // Language switch must NOT trigger any extra API fetches
    expect(fetchSpy.mock.calls.length).toBe(fetchCountBeforeSwitch);

    // Check ECharts trend chart option updated to English labels & tooltip formatter
    const initMock = vi.mocked(echarts.init);
    const chartInstance = initMock.mock.results[0]?.value as { setOption: ReturnType<typeof vi.fn> };
    const lineOption = [...chartInstance.setOption.mock.calls]
      .reverse()
      .map((call) => call[0] as {
        tooltip?: { valueFormatter?: (v: unknown) => string };
        series?: Array<{ name?: string; type?: string }>;
      })
      .find((opt) => opt.series?.some((s) => s.type === 'line'));
    expect(lineOption).toBeDefined();
    const seriesNames = (lineOption?.series ?? []).map((s) => s.name);
    expect(seriesNames).toContain('IPv4 Download');
    expect(lineOption?.tooltip?.valueFormatter?.(null)).toBe('No data');

    // Switch back to Simplified Chinese
    await user.click(within(switcher).getByText('简体中文'));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '网络流量使用' })).toBeInTheDocument();
    });
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(fetchSpy.mock.calls.length).toBe(fetchCountBeforeSwitch);

    // Switch to English again, unmount and remount to simulate browser reload
    await user.click(within(switcher).getByText('English'));
    await waitFor(() => {
      expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');
    });
    firstMount.unmount();

    renderAt('/network');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Network Traffic Usage' })).toBeInTheDocument();
    });
    expect(document.documentElement.lang).toBe('en-US');
  }, 15000);

  it('localizes Overview (including GPU occupant states), GPU, and Disk pages in English', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en-US');
    setupMockApi();

    // 1. Overview page & GPU occupant states
    const overviewView = renderAt('/overview');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Cluster Overview' })).toBeInTheDocument();
    });
    expect(screen.getByText('Registered Servers')).toBeInTheDocument();
    expect(screen.getByText('2 servers')).toBeInTheDocument();
    expect(screen.getByText('Per-Minute Server Resource Status')).toBeInTheDocument();

    // GPU 10: active users alice + UID 1002 (VRAM unknown) + incomplete list
    const gpu10 = screen.getByTestId('overview-gpu-1-10');
    expect(within(gpu10).getByText('Active users')).toBeInTheDocument();
    expect(within(gpu10).getByText('alice')).toBeInTheDocument();
    expect(within(gpu10).getByText('UID 1002')).toBeInTheDocument();
    expect(within(gpu10).getByText('VRAM unknown')).toBeInTheDocument();
    expect(within(gpu10).getByText('Process list may be incomplete')).toBeInTheDocument();

    // GPU 11: no active processes
    const gpu11 = screen.getByTestId('overview-gpu-1-11');
    expect(within(gpu11).getByText('No active processes')).toBeInTheDocument();

    // GPU 12: occupants null -> telemetry unavailable
    const gpu12 = screen.getByTestId('overview-gpu-1-12');
    expect(within(gpu12).getByText('Active user telemetry unavailable')).toBeInTheDocument();

    // GPU 20 on offline server: offline, current usage unknown
    const gpu20 = screen.getByTestId('overview-gpu-2-20');
    expect(within(gpu20).getByText('Offline, current usage unknown')).toBeInTheDocument();
    overviewView.unmount();

    // 2. GPU page
    const gpuView = renderAt('/gpu?tab=users');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'GPU & Memory Monitoring' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(await screen.findByText('User GPU Equivalents')).toBeInTheDocument();
    expect(await screen.findByText('User GPU Equivalents')).toBeInTheDocument();
    gpuView.unmount();

    // 3. Disk page
    const diskView = renderAt('/disk');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Disk' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(await screen.findByText('Filesystem Mount Capacity Details (by Server)')).toBeInTheDocument();
    expect(await screen.findByText('Home Directory Sum')).toBeInTheDocument();
    diskView.unmount();
  });

  it('localizes CPU & Memory page and Network API error diagnostics in English', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en-US');
    setupMockApi();

    // 4. CPU & Memory page
    const cpuView = renderAt('/cpu');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'CPU & Memory' })).toBeInTheDocument();
    });
    expect(screen.getByText('Host Trends Comparison')).toBeInTheDocument();
    expect(screen.getByText('User Resource Statistics')).toBeInTheDocument();
    expect(screen.getByText('Host Avg Utilization (selected range)')).toBeInTheDocument();
    expect(screen.getByText('Host Avg Used / Total Memory')).toBeInTheDocument();
    cpuView.unmount();

    // 5. Network page error state (HTTP 500 preserved in English message)
    vi.restoreAllMocks();
    setupMockApi({ failNetwork: true });
    const netErrView = renderAt('/network');
    await waitFor(() => {
      expect(screen.getByText('Failed to load network traffic summary')).toBeInTheDocument();
    });
    expect(screen.getAllByText('Request failed (HTTP 500)').length).toBeGreaterThan(0);
    netErrView.unmount();

    // Verify formatErrorMessage preserves backend diagnostic message + HTTP status
    const enT = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate('en-US', key, params);
    const zhT = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate('zh-CN', key, params);
    expect(formatErrorMessage(new ApiError('bad query', 400, '/api/v1/network', 'bad query'), enT)).toBe(
      'bad query (HTTP 400)',
    );
    expect(formatErrorMessage(new ApiError('HTTP 503', 503, '/api/v1/network'), zhT)).toBe(
      '请求失败 (HTTP 503)',
    );
  });
});
