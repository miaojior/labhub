import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ConfigProvider, theme as antdTheme } from 'antd';
import type { ThemeConfig } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import { AppShell } from './components/AppShell';
import { useServers } from './hooks/useServers';
import { I18nProvider, useI18n } from './i18n';
import { CpuMemoryPage } from './pages/CpuMemoryPage';
import { DiskPage } from './pages/DiskPage';
import { GpuPage } from './pages/GpuPage';
import { NetworkPage } from './pages/NetworkPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { OverviewPage } from './pages/OverviewPage';
import { WikiPage } from './pages/WikiPage';
import { ThemeProvider } from './theme/ThemeProvider';
import { useTheme } from './theme/themeContext';

const BASE_FONT_FAMILY =
  "'Punctuation SC', 'Inter', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

function buildAntdTheme(isDark: boolean): ThemeConfig {
  if (isDark) {
    return {
      algorithm: antdTheme.darkAlgorithm,
      token: {
        colorPrimary: '#2563eb',
        colorInfo: '#38bdf8',
        colorSuccess: '#10b981',
        colorWarning: '#f59e0b',
        colorError: '#ef4444',
        colorText: '#f1f5f9',
        colorTextSecondary: '#94a3b8',
        colorTextTertiary: '#64748b',
        colorBgBase: '#0b1220',
        colorBgLayout: '#0b1220',
        colorBgContainer: '#131e32',
        colorBgElevated: '#17243b',
        colorBorder: '#2b3c57',
        colorBorderSecondary: '#203048',
        borderRadius: 6,
        fontSize: 13,
        fontFamily: BASE_FONT_FAMILY,
      },
      components: {
        Layout: {
          bodyBg: '#0b1220',
          headerBg: '#0f172a',
          siderBg: '#0f172a',
        },
        Table: {
          cellPaddingBlockSM: 7,
          cellPaddingInlineSM: 10,
          headerBg: '#17243b',
          headerColor: '#f1f5f9',
          borderColor: '#22334d',
          rowHoverBg: '#1a2a44',
        },
        Tabs: {
          horizontalMargin: '0 0 14px 0',
        },
        Drawer: {
          colorBgElevated: '#111c2e',
        },
        Select: {
          colorBgContainer: '#17243b',
        },
        Input: {
          colorBgContainer: '#17243b',
        },
      },
    };
  }

  return {
    algorithm: antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: '#1d5ef0',
      colorInfo: '#0284c7',
      colorSuccess: '#059669',
      colorWarning: '#d97706',
      colorError: '#dc2626',
      colorText: '#0f172a',
      colorTextSecondary: '#475569',
      colorTextTertiary: '#64748b',
      colorBgBase: '#ffffff',
      colorBgLayout: '#eef3f8',
      colorBgContainer: '#ffffff',
      colorBgElevated: '#ffffff',
      colorBorder: '#c4d3e3',
      colorBorderSecondary: '#dce5f0',
      borderRadius: 6,
      fontSize: 13,
      fontFamily: BASE_FONT_FAMILY,
    },
    components: {
      Layout: {
        bodyBg: '#eef3f8',
        headerBg: '#ffffff',
        siderBg: '#ffffff',
      },
      Table: {
        cellPaddingBlockSM: 7,
        cellPaddingInlineSM: 10,
        headerBg: '#f8fafc',
        headerColor: '#1e293b',
        borderColor: '#e2e8f0',
        rowHoverBg: '#f0f7ff',
      },
      Tabs: {
        horizontalMargin: '0 0 14px 0',
      },
      Drawer: {
        colorBgElevated: '#ffffff',
      },
      Select: {
        colorBgContainer: '#ffffff',
      },
      Input: {
        colorBgContainer: '#ffffff',
      },
    },
  };
}

export function LocalizedAntdProvider({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const { isDark } = useTheme();
  const themeConfig = useMemo(() => buildAntdTheme(isDark), [isDark]);

  return (
    <ConfigProvider
      locale={locale === 'en-US' ? enUS : zhCN}
      button={{ autoInsertSpace: false }}
      theme={themeConfig}
    >
      {children}
    </ConfigProvider>
  );
}

function AppRoutesInner() {
  const { pathname, search, hash } = useLocation();
  const isWiki = pathname === '/wiki' || pathname.startsWith('/wiki/');
  const {
    servers,
    serverMap,
    loading: serversLoading,
    error: serversError,
    lastUpdated: serversUpdatedAt,
    reload: reloadServers,
  } = useServers(!isWiki);

  const [pageUpdatedAt, setPageUpdatedAt] = useState<Date | null>(null);
  const handleDataUpdated = useCallback((d: Date) => {
    setPageUpdatedAt(d);
  }, []);

  const latestUpdated = pageUpdatedAt ?? serversUpdatedAt;

  return (
    <AppShell isWiki={isWiki} servers={servers} lastUpdated={latestUpdated}>
      <Routes>
        <Route path="/" element={<Navigate to="/overview" replace />} />
        <Route path="/wiki/*" element={<WikiPage />} />
        <Route
          path="/network"
          element={
            <NetworkPage
              servers={servers}
              serverMap={serverMap}
              serversLoading={serversLoading}
              onDataUpdated={handleDataUpdated}
            />
          }
        />
        <Route
          path="/gpu"
          element={
            <GpuPage
              servers={servers}
              serverMap={serverMap}
              serversLoading={serversLoading}
              onDataUpdated={handleDataUpdated}
            />
          }
        />
        <Route
          path="/cpu"
          element={
            <CpuMemoryPage
              servers={servers}
              serverMap={serverMap}
              serversLoading={serversLoading}
              onDataUpdated={handleDataUpdated}
            />
          }
        />
        <Route
          path="/memory"
          element={<Navigate to={{ pathname: '/cpu', search, hash }} replace />}
        />
        <Route
          path="/disk"
          element={
            <DiskPage
              servers={servers}
              serverMap={serverMap}
              serversLoading={serversLoading}
              onDataUpdated={handleDataUpdated}
            />
          }
        />
        <Route
          path="/overview"
          element={
            <OverviewPage
              servers={servers}
              serversLoading={serversLoading}
              serversError={serversError}
              onReloadServers={reloadServers}
              onDataUpdated={handleDataUpdated}
            />
          }
        />
        <Route
          path="/notifications"
          element={
            <NotificationsPage
              servers={servers}
              serverMap={serverMap}
              serversLoading={serversLoading}
              onDataUpdated={handleDataUpdated}
            />
          }
        />
        <Route path="*" element={<Navigate to="/network" replace />} />
      </Routes>
    </AppShell>
  );
}

export function AppRoutes() {
  const { isProvided: i18nProvided } = useI18n();
  const { isProvided: themeProvided } = useTheme();
  if (!i18nProvided || !themeProvided) {
    return (
      <ThemeProvider>
        <I18nProvider>
          <LocalizedAntdProvider>
            <AppRoutesInner />
          </LocalizedAntdProvider>
        </I18nProvider>
      </ThemeProvider>
    );
  }
  return <AppRoutesInner />;
}

export function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <LocalizedAntdProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </LocalizedAntdProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}

export default App;
