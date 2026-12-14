import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, Drawer, Grid, Layout, Radio, Tooltip } from 'antd';
import {
  BellOutlined,
  DashboardOutlined,
  DesktopOutlined,
  GlobalOutlined,
  HddOutlined,
  MenuOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { LOCALE_OPTIONS, type Locale, useI18n } from '../i18n';
import { useTheme } from '../theme/themeContext';
import { formatBeijingDateTime } from '../utils/time';
import { buildNavigationSearch, parseSharedFiltersFromSearch } from '../utils/queryState';
import type { ServerRow } from '../api/types';
import { NotificationsDrawer } from './NotificationsDrawer';

const { Header, Content } = Layout;
const { useBreakpoint } = Grid;

function SunIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

export interface AppShellProps {
  children: ReactNode;
  isWiki: boolean;
  servers: ServerRow[];
  lastUpdated: Date | null;
}

export function AppShell({ children, isWiki, servers, lastUpdated }: AppShellProps) {
  const { locale, setLocale, t } = useI18n();
  const { isDark, toggleTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const screens = useBreakpoint();
  const isDesktop = screens.lg ?? true;

  const location = useLocation();
  const navigate = useNavigate();

  const navItems = useMemo(
    () => [
      {
        key: '/overview',
        label: t('nav.overview'),
        icon: <DashboardOutlined />,
        title: t('nav.overviewTitle'),
      },
      {
        key: '/network',
        label: t('nav.network'),
        icon: <GlobalOutlined />,
        title: t('nav.networkTitle'),
      },
      {
        key: '/gpu',
        label: t('nav.gpu'),
        icon: <ThunderboltOutlined />,
        title: t('nav.gpuTitle'),
      },
      {
        key: '/cpu',
        label: t('nav.cpu'),
        icon: <DesktopOutlined />,
        title: t('nav.cpuTitle'),
      },
      {
        key: '/disk',
        label: t('nav.disk'),
        icon: <HddOutlined />,
        title: t('nav.diskTitle'),
      },
      {
        key: '/notifications',
        label: t('nav.notifications'),
        icon: <BellOutlined />,
        title: t('nav.notificationsTitle'),
      },
    ],
    [t],
  );

  const currentNav = useMemo(
    () => navItems.find((item) => location.pathname.startsWith(item.key)) ?? navItems[0],
    [location.pathname, navItems],
  );
  const currentPageTitle = isWiki ? t('wiki.title') : currentNav.title;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = t('app.documentTitle', { page: currentPageTitle });
    }
  }, [currentPageTitle, t]);

  const onlineCount = useMemo(() => servers.filter((s) => s.online).length, [servers]);
  const serverMap = useMemo(() => {
    const map = new Map<string, ServerRow>();
    for (const s of servers) {
      map.set(s.id, s);
    }
    return map;
  }, [servers]);

  const handleNavClick = (key: string) => {
    if (key === '/notifications') {
      navigate('/notifications');
      setMobileMenuOpen(false);
      return;
    }
    const currentFilters = parseSharedFiltersFromSearch(new URLSearchParams(location.search));
    const preservedSearch = buildNavigationSearch(currentFilters);
    navigate(`${key}${preservedSearch}`);
    setMobileMenuOpen(false);
  };

  const renderSidebarNav = () => (
    <nav className="labhub-sider-nav" aria-label={t('nav.monitoringGroup')}>
      <div className="labhub-sider-group">
        <div className="labhub-sider-group-title">{t('nav.monitoringGroup')}</div>
        <ul className="labhub-sider-list">
          {navItems.map((item) => {
            const active = currentNav.key === item.key;
            return (
              <li key={item.key} className="labhub-sider-item">
                <button
                  type="button"
                  className={`labhub-sider-link${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => handleNavClick(item.key)}
                >
                  <span className="labhub-sider-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span className="labhub-sider-label">{item.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );

  const themeToggleLabel = isDark ? t('header.switchToLight') : t('header.switchToDark');

  return (
    <Layout className={`icps-shell${isWiki ? ' is-wiki' : ''}`}>
      <Header className="labhub-topbar">
        <div className="labhub-top-left">
          {!isWiki && !isDesktop ? (
            <Button
              type="text"
              size="small"
              className="labhub-mobile-menu-btn"
              aria-label={t('header.openNavMenu')}
              icon={<MenuOutlined />}
              onClick={() => setMobileMenuOpen(true)}
            />
          ) : null}
          <div className="labhub-top-brand">
            <span className="icps-brand-mark" aria-hidden="true">
              LH
            </span>
            <span className="labhub-top-brand-text">{t('app.brand')}</span>
          </div>
        </div>

        <nav className="labhub-module-nav" aria-label={t('nav.modules')}>
          <button
            type="button"
            className={`labhub-module-link${isWiki ? '' : ' is-active'}`}
            aria-label={t('nav.serverStatus')}
            aria-current={isWiki ? undefined : 'page'}
            data-testid="module-server-status"
            onClick={() => navigate('/overview')}
          >
            {t('nav.serverStatus')}
          </button>
          <button
            type="button"
            className={`labhub-module-link${isWiki ? ' is-active' : ''}`}
            aria-label={t('nav.wiki')}
            aria-current={isWiki ? 'page' : undefined}
            data-testid="module-wiki"
            onClick={() => navigate('/wiki/')}
          >
            {t('nav.wiki')}
          </button>
        </nav>

        <div className="labhub-top-utilities">
          {isWiki ? null : (
            <>
              <Tooltip title={t('header.notifications')}>
                <button
                  type="button"
                  className="labhub-icon-btn icps-header-bell-btn"
                  aria-label={t('header.notifications')}
                  aria-expanded={notificationsOpen}
                  aria-controls="icps-notifications-drawer"
                  data-testid="notifications-bell"
                  onClick={() => setNotificationsOpen(true)}
                >
                  <BellOutlined />
                </button>
              </Tooltip>
              <span className="labhub-top-divider" aria-hidden="true" />
            </>
          )}

          <Tooltip title={themeToggleLabel}>
            <button
              type="button"
              className="labhub-icon-btn"
              aria-label={themeToggleLabel}
              aria-pressed={isDark}
              data-testid="theme-switcher"
              onClick={toggleTheme}
            >
              {isDark ? <SunIcon /> : <MoonIcon />}
            </button>
          </Tooltip>

          <span className="labhub-top-divider" aria-hidden="true" />

          <div
            role="radiogroup"
            aria-label={t('header.languageSwitcher')}
            className="icps-lang-switcher labhub-language-switcher"
            data-testid="language-switcher"
          >
            <Radio.Group
              size="small"
              optionType="button"
              buttonStyle="solid"
              value={locale}
              onChange={(e) => setLocale(e.target.value as Locale)}
              options={LOCALE_OPTIONS.map((opt) => ({
                value: opt.value,
                label: opt.label,
              }))}
            />
          </div>
        </div>
      </Header>

      <div className="labhub-workspace">
        {isWiki ? null : isDesktop ? (
          <aside className="icps-sider">{renderSidebarNav()}</aside>
        ) : (
          <Drawer
            placement="left"
            open={mobileMenuOpen}
            onClose={() => setMobileMenuOpen(false)}
            width={264}
            styles={{ body: { padding: '12px 16px' } }}
            title={t('app.brand')}
          >
            {renderSidebarNav()}
          </Drawer>
        )}

        <main className="labhub-main">
          <Content className={isWiki ? 'labhub-wiki-content' : 'icps-content'}>
            {isWiki ? null : (
              <div className="labhub-page-header">
                <h1 className="labhub-page-title">{currentNav.title}</h1>
                <div className="labhub-page-meta">
                  <span className="labhub-meta-chip">
                    <span
                      className={`icps-dot ${onlineCount > 0 ? 'icps-dot-online' : 'icps-dot-offline'}`}
                    />
                    <span>{t('header.nodesOnline', { online: onlineCount, total: servers.length })}</span>
                  </span>
                  <span className="labhub-meta-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="labhub-meta-tz">{t('header.timezoneBadge')}</span>
                  {lastUpdated ? (
                    <>
                      <span className="labhub-meta-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="labhub-meta-item tabular-nums">
                        {t('header.updatedAt', { time: formatBeijingDateTime(lastUpdated) })}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
            )}
            {children}
          </Content>
        </main>
      </div>

      {isWiki ? null : (
        <NotificationsDrawer
          open={notificationsOpen}
          onClose={() => setNotificationsOpen(false)}
          serverMap={serverMap}
        />
      )}
    </Layout>
  );
}
