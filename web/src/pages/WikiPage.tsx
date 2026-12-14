import { useCallback, useEffect, useRef, useState } from 'react';
import { LOCALE_MESSAGE_TYPE, type Locale, useI18n } from '../i18n';
import { THEME_MESSAGE_TYPE, useTheme } from '../theme/themeContext';

const WIKI_BASE = '/wiki/docs/';
const WIKI_READY_MESSAGE_TYPE = 'labhub-wiki-ready';

function getWikiEntrySrc(locale: Locale): string {
  return locale === 'en-US' ? `${WIKI_BASE}en/` : WIKI_BASE;
}

export function WikiPage() {
  const { locale, t } = useI18n();
  const { theme } = useTheme();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const frameReadyRef = useRef(false);
  const latestThemeRef = useRef(theme);
  const latestLocaleRef = useRef(locale);
  latestThemeRef.current = theme;
  latestLocaleRef.current = locale;

  const [frameSrc, setFrameSrc] = useState<string>(() => getWikiEntrySrc(locale));

  const postToFrame = useCallback((payload: Record<string, unknown>) => {
    const frame = frameRef.current;
    if (!frame?.contentWindow) return;
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : '*';
      frame.contentWindow.postMessage(payload, origin === 'null' ? '*' : origin);
    } catch {
      // Ignore cross-origin or detached iframe errors
    }
  }, []);

  const syncThemeToFrame = useCallback(
    (nextTheme: 'light' | 'dark') => {
      postToFrame({ type: THEME_MESSAGE_TYPE, theme: nextTheme });
    },
    [postToFrame],
  );

  const syncLocaleToFrame = useCallback(
    (nextLocale: Locale) => {
      if (frameReadyRef.current) {
        postToFrame({ type: LOCALE_MESSAGE_TYPE, locale: nextLocale });
      } else {
        setFrameSrc(getWikiEntrySrc(nextLocale));
      }
    },
    [postToFrame],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (frameRef.current?.contentWindow && event.source !== frameRef.current.contentWindow) {
        return;
      }
      const data = event.data as { type?: unknown } | null;
      if (data?.type === WIKI_READY_MESSAGE_TYPE) {
        frameReadyRef.current = true;
        postToFrame({ type: THEME_MESSAGE_TYPE, theme: latestThemeRef.current });
        postToFrame({ type: LOCALE_MESSAGE_TYPE, locale: latestLocaleRef.current });
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [postToFrame]);

  useEffect(() => {
    syncThemeToFrame(theme);
  }, [theme, syncThemeToFrame]);

  useEffect(() => {
    syncLocaleToFrame(locale);
  }, [locale, syncLocaleToFrame]);

  return (
    <iframe
      ref={frameRef}
      className="labhub-wiki-frame"
      src={frameSrc}
      title={t('wiki.frameTitle')}
      loading="lazy"
      onLoad={() => {
        syncThemeToFrame(theme);
        if (frameReadyRef.current) {
          postToFrame({ type: LOCALE_MESSAGE_TYPE, locale });
        }
      }}
    />
  );
}
