import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AppRoutes } from '../App';
import { LOCALE_STORAGE_KEY } from '../i18n';
import { THEME_STORAGE_KEY } from '../theme/themeContext';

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

function setupMockApi() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/labhub-config.json') {
      return jsonResponse({ groupName: 'Example' });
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
        ],
      });
    }
    if (url === '/api/v1/overview') {
      return jsonResponse({ rows: [] });
    }
    return jsonResponse({ rows: [] });
  });
}

describe('LabHub light/dark theme integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.classList.remove('dark');
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    document.documentElement.classList.remove('dark');
    delete document.documentElement.dataset.theme;
  });

  it('toggles light/dark theme, persists to vitepress-theme-appearance, and preserves route without extra fetches', async () => {
    const user = userEvent.setup();
    const fetchSpy = setupMockApi();

    renderAt('/overview?server=1');
    expect(await screen.findByRole('heading', { level: 1, name: '集群总览' })).toBeInTheDocument();

    const fetchCountBeforeToggle = fetchSpy.mock.calls.length;
    const toggleBtn = screen.getByTestId('theme-switcher');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    await user.click(toggleBtn);

    await waitFor(() => {
      expect(document.documentElement.classList.contains('dark')).toBe(true);
    });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/overview?server=1');
    expect(fetchSpy.mock.calls.length).toBe(fetchCountBeforeToggle);

    await user.click(toggleBtn);
    await waitFor(() => {
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(fetchSpy.mock.calls.length).toBe(fetchCountBeforeToggle);
  });

  it('keeps /wiki/ independent of monitoring API calls and preserves theme state', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    const fetchSpy = setupMockApi();

    renderAt('/wiki/');
    expect(await screen.findByTitle('Example 知识库')).toHaveAttribute('src', '/wiki/docs/');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(fetchSpy.mock.calls.some(([url]) => String(url).startsWith('/api/v1/'))).toBe(false);
  });

  it('switches the embedded Wiki locale when toggling global language', async () => {
    const user = userEvent.setup();
    setupMockApi();

    renderAt('/wiki/');
    expect(await screen.findByTitle('Example 知识库')).toHaveAttribute('src', '/wiki/docs/');

    const switcher = screen.getByTestId('language-switcher');
    await user.click(within(switcher).getByText('English'));

    await waitFor(() => {
      expect(screen.getByTitle('Example Wiki')).toHaveAttribute('src', '/wiki/docs/en/');
    });
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en-US');

    await user.click(within(switcher).getByText('简体中文'));
    await waitFor(() => {
      expect(screen.getByTitle('Example 知识库')).toHaveAttribute('src', '/wiki/docs/');
    });
  });

  it('opens English Wiki entry directly when saved global locale is en-US', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en-US');
    setupMockApi();

    renderAt('/wiki/');
    expect(await screen.findByTitle('Example Wiki')).toHaveAttribute('src', '/wiki/docs/en/');
  });
});
