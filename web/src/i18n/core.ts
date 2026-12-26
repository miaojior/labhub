import { createContext, useContext } from 'react';
import { ApiError } from '../api/client';
import { enUSMessages } from './enUS';
import { type MessageKey, zhCNMessages } from './zhCN';

export type Locale = 'zh-CN' | 'en-US';
export type { MessageKey };

export const DEFAULT_GROUP_NAME = 'Example';
export const DEFAULT_LOCALE: Locale = 'zh-CN';
export const LOCALE_STORAGE_KEY = 'icps.webui.locale';
export const LOCALE_MESSAGE_TYPE = 'labhub-locale-change';

export const LOCALE_OPTIONS: ReadonlyArray<{ value: Locale; label: string }> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' },
];

export const MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCNMessages,
  'en-US': enUSMessages,
};

export type MessageParams = Record<string, string | number>;
export type TranslateFn = (key: MessageKey, params?: MessageParams) => string;

export function isValidLocale(value: unknown): value is Locale {
  return value === 'zh-CN' || value === 'en-US';
}

export function normalizeGroupName(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_GROUP_NAME;

  const groupName = value.trim();
  return groupName && groupName.length <= 40 ? groupName : DEFAULT_GROUP_NAME;
}

export function readStoredLocale(): Locale {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_LOCALE;
    }
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isValidLocale(stored) ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function writeStoredLocale(locale: Locale): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage unavailable (private mode / quota / security error) — keep in-memory state working.
  }
}

const PLURAL_TOKEN_RE = /\{(\w+),\s*plural,\s*one\s*\{([^{}]*)\}\s*other\s*\{([^{}]*)\}\}/g;
const PARAM_TOKEN_RE = /\{(\w+)\}/g;

export function formatMessage(
  template: string,
  params?: MessageParams,
): string {
  if (!params) return template;

  const withPlurals = template.replace(
    PLURAL_TOKEN_RE,
    (match, name: string, oneForm: string, otherForm: string) => {
      const raw = params[name];
      if (raw === undefined) return match;
      const numeric = typeof raw === 'number' ? raw : Number(raw);
      const chosen = numeric === 1 ? oneForm : otherForm;
      return chosen.replace(/#/g, String(raw));
    },
  );

  return withPlurals.replace(PARAM_TOKEN_RE, (match, name: string) => {
    const val = params[name];
    return val === undefined ? match : String(val);
  });
}

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: MessageParams,
): string {
  const catalog = MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
  const template = catalog[key] ?? MESSAGES[DEFAULT_LOCALE][key];
  return formatMessage(template, { groupName: DEFAULT_GROUP_NAME, ...params });
}

/**
 * Formats an error into a localized user-facing string while preserving HTTP status
 * and backend diagnostic messages when available.
 */
export function formatErrorMessage(
  error: unknown,
  t: TranslateFn,
  fallbackKey: MessageKey = 'error.requestFailed',
): string {
  if (error === null || error === undefined) {
    return t(fallbackKey);
  }
  if (typeof error === 'string') {
    return error.trim() ? error : t(fallbackKey);
  }
  if (error instanceof ApiError) {
    if (error.serverMessage && error.serverMessage.trim().length > 0) {
      return `${error.serverMessage.trim()} (HTTP ${error.status})`;
    }
    return t('error.requestFailedWithStatus', { status: error.status });
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return t('error.requestTimeout');
  }
  if (error instanceof TypeError) {
    const detail = error.message?.trim();
    const base = t('error.networkError');
    return detail ? `${base} (${detail})` : base;
  }
  if (error instanceof Error) {
    return error.message.trim() ? error.message : t(fallbackKey);
  }
  return t(fallbackKey);
}

export interface I18nContextValue {
  locale: Locale;
  groupName: string;
  setLocale: (next: Locale) => void;
  t: TranslateFn;
  isProvided: boolean;
}

const defaultTranslate: TranslateFn = (key, params) => translate(DEFAULT_LOCALE, key, params);

export const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  groupName: DEFAULT_GROUP_NAME,
  setLocale: () => {},
  t: defaultTranslate,
  isProvided: false,
});

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
