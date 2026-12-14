import { createContext, useContext } from 'react';

export type ThemeMode = 'light' | 'dark';

/**
 * VitePress native localStorage key so LabHub shell and embedded VitePress Wiki
 * share the exact same persisted appearance setting without conflict.
 */
export const THEME_STORAGE_KEY = 'vitepress-theme-appearance';
export const THEME_MESSAGE_TYPE = 'labhub-theme-change';

function safeGetStorage(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export function safeSetThemeStorage(value: ThemeMode): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, value);
    }
  } catch {
    // Ignore storage quota or security restrictions (e.g. private browsing)
  }
}

function detectSystemDark(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    );
  } catch {
    return false;
  }
}

export function readStoredTheme(): ThemeMode {
  const stored = safeGetStorage(THEME_STORAGE_KEY);
  if (stored === 'dark') return 'dark';
  if (stored === 'light') return 'light';
  return detectSystemDark() ? 'dark' : 'light';
}

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}

export interface ThemeContextValue {
  theme: ThemeMode;
  isDark: boolean;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
  isProvided: boolean;
}

export const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  isDark: false,
  setTheme: () => {},
  toggleTheme: () => {},
  isProvided: false,
});

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
