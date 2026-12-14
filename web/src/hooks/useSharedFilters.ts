import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  parseSharedFiltersFromSearch,
  type SharedFilterState,
  writeSharedFiltersToSearch,
} from '../utils/queryState';

export function useSharedFilters() {
  const [searchParams, setSearchParams] = useSearchParams();

  const filters = useMemo(
    () => parseSharedFiltersFromSearch(searchParams),
    [searchParams],
  );

  const updateFilters = useCallback(
    (
      updater:
        | Partial<SharedFilterState>
        | ((prev: SharedFilterState) => SharedFilterState),
      replace = true,
    ) => {
      setSearchParams(
        (prevSearch) => {
          const current = parseSharedFiltersFromSearch(prevSearch);
          const next =
            typeof updater === 'function' ? updater(current) : { ...current, ...updater };
          return writeSharedFiltersToSearch(next, prevSearch);
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  const getParam = useCallback((key: string): string => searchParams.get(key) ?? '', [searchParams]);

  const setParam = useCallback(
    (key: string, value: string | undefined, replace = true) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value === undefined || value === '') {
            next.delete(key);
          } else {
            next.set(key, value);
          }
          return next;
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  return {
    filters,
    updateFilters,
    searchParams,
    getParam,
    setParam,
  };
}
