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

function renderApp(initialEntries: string[]) {
  return render(
    <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }}>
      <MemoryRouter initialEntries={initialEntries}>
        <AppRoutes />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe('Network page integration (BigInt, filters, debounce, trend)', () => {
  it('fetches users independent of scope and renders exact BigInt totals synchronized with table search', async () => {
    const calledUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);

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
          ],
        });
      }

      if (url.startsWith('/api/v1/users')) {
        return jsonResponse({
          rows: [
            { server_id: '1', uid: 0, username: 'root', default_selected: true },
            { server_id: '1', uid: 1001, username: 'alice', default_selected: true },
            { server_id: '1', uid: 1002, username: 'bob', default_selected: true },
          ],
        });
      }

      if (url.startsWith('/api/v1/network?')) {
        if (url.includes('group_by=trend')) {
          return jsonResponse({
            rows: [
              {
                bucket_start: '2026-12-02T06:00:00+08:00',
                bucket_end: '2026-12-02T12:00:00+08:00',
                granularity: '6h',
                ipv4_down_bytes: '1073741824',
                ipv4_up_bytes: '0',
                ipv6_down_bytes: '0',
                ipv6_up_bytes: '0',
              },
              {
                bucket_start: '2026-12-02T18:00:00+08:00',
                bucket_end: '2026-12-03T00:00:00+08:00',
                granularity: '6h',
                ipv4_down_bytes: '0',
                ipv4_up_bytes: '0',
                ipv6_down_bytes: '0',
                ipv6_up_bytes: '0',
              },
            ],
            coverage: [
              {
                start: '2026-11-26T00:00:00+08:00',
                end: '2026-12-03T00:00:00+08:00',
                source: 'hourly',
              },
            ],
          });
        }
        return jsonResponse({
          rows: [
            {
              server_id: '1',
              uid: 1001,
              username: 'alice',
              ipv4_down_bytes: '9007199254740993', // > MAX_SAFE_INTEGER
              ipv4_up_bytes: '1048576',
              ipv6_down_bytes: '0',
              ipv6_up_bytes: '0',
            },
            {
              server_id: '1',
              uid: 1002,
              username: 'bob',
              ipv4_down_bytes: '9007199254740995', // > MAX_SAFE_INTEGER
              ipv4_up_bytes: '2097152',
              ipv6_down_bytes: '0',
              ipv6_up_bytes: '0',
            },
          ],
          coverage: [
            {
              start: '2026-11-26T00:00:00+08:00',
              end: '2026-12-02T09:00:00+08:00',
              source: 'hourly',
            },
            {
              start: '2026-12-02T09:00:00+08:00',
              end: '2026-12-03T00:00:00+08:00',
              source: 'detail',
            },
          ],
        });
      }

      return jsonResponse({ rows: [] });
    });

    const user = userEvent.setup();
    renderApp(['/network']);

    // Network defaults to the public IPv4 billing view.
    await waitFor(() => {
      expect(screen.getByText('网络流量使用')).toBeInTheDocument();
      expect(screen.getByText('alice (UID 1001)')).toBeInTheDocument();
    });

    expect(screen.getByText('计费重点')).toBeInTheDocument();

    // Verify /api/v1/users was requested WITHOUT scope parameter
    const usersCall = calledUrls.find((u) => u.startsWith('/api/v1/users'));
    expect(usersCall).toBeDefined();
    expect(usersCall).not.toContain('scope=');

    // Verify /api/v1/network defaults: preset=7d, user_mode=default, scope=public
    expect(await screen.findByText(/每 6 小时 · 每个点为该时段用量/)).toBeInTheDocument();
    const chart = vi.mocked(echarts.init).mock.results[0].value as echarts.ECharts;
    const options = vi.mocked(chart.setOption).mock.calls.map(([option]) => option as {
      tooltip?: { valueFormatter?: (value: number | null) => string };
      series?: { type: string; data: (number | null)[]; connectNulls?: boolean }[];
    });
    const line = options.reverse().find((option) => option.series?.[0]?.type === 'line');
    expect(line?.series?.[0]).toMatchObject({ data: [1, null, 0], connectNulls: false });
    expect(line?.tooltip?.valueFormatter?.(null)).toBe('无观测');
    expect(line?.tooltip?.valueFormatter?.(0)).toBe('0 B');

    const netCall = calledUrls.find(
      (u) => u.startsWith('/api/v1/network?') && u.includes('group_by=total'),
    );
    expect(netCall).toContain('preset=7d');
    expect(netCall).toContain('user_mode=default');
    expect(netCall).toContain('scope=public');

    const filterBar = screen.getByTestId('global-filter-bar');
    const resourcePanel = within(filterBar).getByRole('group', { name: '资源筛选' });
    const timePanel = within(filterBar).getByRole('group', { name: '时间筛选' });
    expect(resourcePanel.nextElementSibling).toBe(timePanel);
    expect(within(resourcePanel).getByRole('combobox', { name: '服务器筛选' })).toBeInTheDocument();
    expect(within(resourcePanel).getByRole('radio', { name: '公网' })).toBeInTheDocument();
    expect(within(timePanel).getByRole('textbox', { name: '开始时间（北京时间）' })).toBeInTheDocument();
    expect(within(timePanel).getByRole('textbox', { name: '结束时间（北京时间）' })).toBeInTheDocument();
    const timeGroup = within(timePanel).getByRole('radiogroup', { name: '快捷时间' });
    const labels = ['今天', '近 7 天', '近 30 天', '近 90 天', '全部'];
    const radios = within(timeGroup).getAllByRole('radio');
    expect(radios).toHaveLength(labels.length);
    radios.forEach((radio, index) => expect(radio).toHaveAccessibleName(labels[index]));

    // Verify KPI card shows exact BigInt sum of both users (18,014,398,509,481,988 B = 16.00 PiB)
    const cards = screen.getAllByTestId('metric-card');
    expect(within(cards[0]).getByText('16.00 PiB')).toBeInTheDocument();

    // Filter table by "alice" -> KPI card and table summary update in lockstep to 8.00 PiB
    const searchBox = screen.getByLabelText('搜索表格用户');
    await user.type(searchBox, 'alice');

    await waitFor(() => {
      expect(within(cards[0]).getByText('8.00 PiB')).toBeInTheDocument();
      expect(screen.queryByText('bob (UID 1002)')).not.toBeInTheDocument();
    });

    await user.click(within(timeGroup).getByText('近 90 天'));
    await waitFor(() => {
      expect(calledUrls.some((url) => url.startsWith('/api/v1/network?') && url.includes('preset=90d'))).toBe(true);
    });
  });

  it(
    'handles Clear users (user_mode=selected without uid) and directly editable Beijing time without late-response overwrite',
    async () => {
      const calledUrls: string[] = [];
      const delayedHolder: { resolve: ((res: Response) => void) | null } = { resolve: null };
      let firstSummaryPending = true;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        calledUrls.push(url);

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
            ],
          });
        }

        if (
          firstSummaryPending &&
          url.startsWith('/api/v1/network?') &&
          url.includes('group_by=total')
        ) {
          firstSummaryPending = false;
          return new Promise<Response>((resolve) => {
            delayedHolder.resolve = resolve;
          });
        }

        return jsonResponse({ rows: [] });
      });

      const user = userEvent.setup();
      renderApp(['/network']);

      // Directly edit start & end time while first response is still in flight
      const startInput = (await screen.findByLabelText('开始时间（北京时间）')) as HTMLInputElement;
      const endInput = screen.getByLabelText('结束时间（北京时间）') as HTMLInputElement;
      await user.clear(startInput);
      await user.type(startInput, '2026-12-01 08:00');
      await user.clear(endInput);
      await user.type(endInput, '2026-12-02 09:30');

      // Late response resolves now — must NOT overwrite user-edited start/end inputs
      delayedHolder.resolve?.(jsonResponse({ rows: [] }));

      expect(startInput.value).toBe('2026-12-01 08:00');
      expect(endInput.value).toBe('2026-12-02 09:30');

      await waitFor(() => {
        const customCall = calledUrls.find(
          (u) =>
            u.startsWith('/api/v1/network?') &&
            u.includes('start=2026-12-01T08%3A00%3A00%2B08%3A00') &&
            u.includes('end=2026-12-02T09%3A30%3A00%2B08%3A00') &&
            !u.includes('preset='),
        );
        expect(customCall).toBeDefined();
      });

      // Click Clear ("清空") button on user filter -> user_mode=selected without uid
      const clearBtn = screen.getByRole('button', { name: '清空' });
      await user.click(clearBtn);

      await waitFor(() => {
        const clearedCall = calledUrls.find(
          (u) =>
            u.startsWith('/api/v1/network?') &&
            u.includes('user_mode=selected') &&
            !u.includes('uid='),
        );
        expect(clearedCall).toBeDefined();
      });
    },
    12000,
  );

  it('shows the summary for an old connection link without fetching connection details', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({ rows: [] }));
    renderApp(['/network?tab=connections&ip=1.1.1.1']);

    expect(await screen.findByRole('heading', { name: '分时段流量趋势' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /连接明细/ })).toBeNull();
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/network?'))).toBe(true);
    });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/network/connections'))).toBe(false);
  });
});
