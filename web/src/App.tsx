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
        colorPrimary: '#5b84e2',
        colorInfo: '#5b84e2',
        colorSuccess: '#4cd890',
        colorWarning: '#eab308',
        colorError: '#e85454',
        colorText: '#e6e8f0',
        colorTextSecondary: '#9ca3b8',
        colorTextTertiary: '#6f778f',
        colorBgBase: '#141622',
        colorBgLayout: '#141622',
        colorBgContainer: '#1c1f2e',
        colorBgElevated: '#222638',
        colorBorder: '#323952',
        colorBorderSecondary: '#2a2f44',
        borderRadius: 6,
        fontSize: 13,
        fontFamily: BASE_FONT_FAMILY,
      },
      components: {
        Layout: {
          bodyBg: '#16171d',
          headerBg: '#1a1c24',
          siderBg: '#13141a',
        },
        Table: {
          cellPaddingBlockSM: 7,
          cellPaddingInlineSM: 10,
          headerBg: '#232632',
          headerColor: '#e6e8f0',
          borderColor: '#2d3140',
          rowHoverBg: '#242836',
        },
        Tabs: {
          horizontalMargin: '0 0 14px 0',
        },
        Drawer: {
          colorBgElevated: '#1a1c24',
        },
        Select: {
          colorBgContainer: '#232632',
        },
        Input: {
          colorBgContainer: '#232632',
        },
      },
    };
  }

  return {
    algorithm: antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: '#395ae3',
      colorInfo: '#395ae3',
      colorSuccess: '#0b9e40',
      colorWarning: '#e68a00',
      colorError: '#d93126',
      colorText: '#1e2433',
      colorTextSecondary: '#525c70',
      colorTextTertiary: '#7d879b',
      colorBgBase: '#ffffff',
      colorBgLayout: '#f2f5fe',
      colorBgContainer: '#ffffff',
      colorBgElevated: '#ffffff',
      colorBorder: '#c9d3eb',
      colorBorderSecondary: '#dce3f4',
      borderRadius: 6,
      fontSize: 13,
      fontFamily: BASE_FONT_FAMILY,
    },
    components: {
      Layout: {
        bodyBg: '#f4f6fb',
        headerBg: '#ffffff',
        siderBg: '#f7f8fc',
      },
      Table: {
        cellPaddingBlockSM: 7,
        cellPaddingInlineSM: 10,
        headerBg: '#f5f7fc',
        headerColor: '#2a3347',
        borderColor: '#e2e6f0',
        rowHoverBg: '#f4f7ff',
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
