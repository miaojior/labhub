import { defineComponent, h } from 'vue';
import { useData } from 'vitepress';
import Teek, { en, zhCn } from 'vitepress-theme-teek';
import type { Theme } from 'vitepress';
import 'vitepress-theme-teek/index.css';
import 'vitepress-theme-teek/theme-chalk/tk-container.css';
import 'vitepress-theme-teek/theme-chalk/tk-blockquote.css';
import 'vitepress-theme-teek/theme-chalk/tk-aside.css';
import 'vitepress-theme-teek/theme-chalk/tk-sidebar.css';
import 'vitepress-theme-teek/theme-chalk/tk-doc-fade-in.css';
import 'vitepress-theme-teek/theme-chalk/tk-doc-h1-gradient.css';
import 'vitepress-theme-teek/theme-chalk/tk-index-rainbow.css';
import './custom.css';

const THEME_STORAGE_KEY = 'vitepress-theme-appearance';
const THEME_MESSAGE_TYPE = 'labhub-theme-change';
const LOCALE_STORAGE_KEY = 'icps.webui.locale';
const LOCALE_MESSAGE_TYPE = 'labhub-locale-change';
const WIKI_READY_MESSAGE_TYPE = 'labhub-wiki-ready';
const WIKI_BASE = '/wiki/docs/';

function applyAppearance(mode: 'light' | 'dark') {
  if (typeof document === 'undefined') return;
  const isDark = mode === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  document.documentElement.style.colorScheme = mode;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

function buildLocalizedWikiPath(currentPath: string, targetLocale: 'zh-CN' | 'en-US'): string {
  const normalized = currentPath.startsWith(WIKI_BASE)
    ? currentPath.slice(WIKI_BASE.length)
    : currentPath.replace(/^\/+/, '');
  const withoutEn =
    normalized === 'en' || normalized === 'en/'
      ? ''
      : normalized.startsWith('en/')
        ? normalized.slice(3)
        : normalized;

  if (targetLocale === 'en-US') {
    return `${WIKI_BASE}en/${withoutEn}`;
  }
  return `${WIKI_BASE}${withoutEn}`;
}

const LocalizedTeekLayout = defineComponent({
  name: 'LabHubTeekLayout',
  setup(_, { slots }) {
    const { localeIndex } = useData();
    return () =>
      h(
        Teek.Layout,
        { locale: localeIndex.value === 'en' ? en : zhCn },
        slots,
      );
  },
});

export default {
  extends: Teek,
  Layout: LocalizedTeekLayout,
  async enhanceApp(ctx) {
    await Teek.enhanceApp?.(ctx);

    if (typeof window === 'undefined') return;

    const isEmbedded = (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

    if (isEmbedded) {
      document.documentElement.classList.add('labhub-embedded');
    }

    const navigateToLocale = async (targetLocale: 'zh-CN' | 'en-US') => {
      const currentPath = window.location.pathname;
      const isCurrentlyEn =
        currentPath === `${WIKI_BASE}en` || currentPath.startsWith(`${WIKI_BASE}en/`);
      if ((targetLocale === 'en-US' && isCurrentlyEn) || (targetLocale === 'zh-CN' && !isCurrentlyEn)) {
        return;
      }

      const targetPath = buildLocalizedWikiPath(currentPath, targetLocale);
      const fallbackRoot = targetLocale === 'en-US' ? `${WIKI_BASE}en/` : WIKI_BASE;
      try {
        await ctx.router.go(targetPath);
        if (ctx.router.route.data.isNotFound && targetPath !== fallbackRoot) {
          await ctx.router.go(fallbackRoot);
        }
      } catch {
        window.location.assign(fallbackRoot);
      }
    };

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: unknown; theme?: unknown; locale?: unknown } | null;
      if (!data) return;

      if (data.type === THEME_MESSAGE_TYPE) {
        if (data.theme === 'dark' || data.theme === 'light') {
          applyAppearance(data.theme);
        }
      } else if (data.type === LOCALE_MESSAGE_TYPE) {
        if (data.locale === 'zh-CN' || data.locale === 'en-US') {
          void navigateToLocale(data.locale);
        }
      }
    });

    window.addEventListener('storage', (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) {
        if (event.newValue === 'dark' || event.newValue === 'light') {
          applyAppearance(event.newValue);
        }
      } else if (event.key === LOCALE_STORAGE_KEY) {
        if (event.newValue === 'zh-CN' || event.newValue === 'en-US') {
          void navigateToLocale(event.newValue);
        }
      }
    });

    if (isEmbedded && window.parent && window.parent !== window) {
      try {
        const origin = window.location.origin;
        window.parent.postMessage(
          { type: WIKI_READY_MESSAGE_TYPE },
          origin === 'null' ? '*' : origin,
        );
      } catch {
        // Ignore cross-origin parent errors
      }
    }
  },
} satisfies Theme;
