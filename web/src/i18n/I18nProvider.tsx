import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import {
  I18nContext,
  type I18nContextValue,
  DEFAULT_GROUP_NAME,
  type Locale,
  type TranslateFn,
  isValidLocale,
  normalizeGroupName,
  readStoredLocale,
  translate,
  writeStoredLocale,
} from './core';

export interface I18nProviderProps {
  children: ReactNode;
  initialLocale?: Locale;
}

export function I18nProvider({ children, initialLocale }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() =>
    isValidLocale(initialLocale) ? initialLocale : readStoredLocale(),
  );
  const [groupName, setGroupName] = useState(DEFAULT_GROUP_NAME);

  useEffect(() => {
    let active = true;

    fetch('/labhub-config.json', { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error('LabHub configuration is unavailable');
        return response.json() as Promise<{ groupName?: unknown }>;
      })
      .then((config) => {
        if (active) setGroupName(normalizeGroupName(config.groupName));
      })
      .catch(() => {
        if (active) setGroupName(DEFAULT_GROUP_NAME);
      });

    return () => {
      active = false;
    };
  }, []);

  const setLocale = useCallback((next: Locale) => {
    if (!isValidLocale(next)) return;
    setLocaleState(next);
    writeStoredLocale(next);
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const t = useCallback<TranslateFn>(
    (key, params) => translate(locale, key, { ...params, groupName }),
    [groupName, locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      groupName,
      setLocale,
      t,
      isProvided: true,
    }),
    [groupName, locale, setLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
