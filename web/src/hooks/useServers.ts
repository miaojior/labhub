import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient, isAbortError } from '../api/client';
import type { ServerRow } from '../api/types';

export interface ServersState {
  servers: ServerRow[];
  serverMap: Map<string, ServerRow>;
  loading: boolean;
  error: unknown;
  hasMore: boolean;
  lastUpdated: Date | null;
  reload: () => void;
}

export function useServers(enabled = true): ServersState {
  const [servers, setServers] = useState<ServerRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<unknown>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [tick, setTick] = useState<number>(0);

  const reload = useCallback(() => {
    setTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const collected: ServerRow[] = [];
        let offset = 0;
        let more = false;
        // Fetch up to 5 pages (5000 servers) without unbounded loops
        for (let page = 0; page < 5; page += 1) {
          const res = await apiClient.listServers({ limit: 1000, offset }, controller.signal);
          collected.push(...res.rows);
          if (res.next_offset !== undefined && res.next_offset > offset) {
            offset = res.next_offset;
            more = true;
          } else {
            more = false;
            break;
          }
        }
        if (!controller.signal.aborted) {
          setServers(collected);
          setHasMore(more);
          setLastUpdated(new Date());
          setLoading(false);
        }
      } catch (err) {
        if (isAbortError(err)) return;
        if (!controller.signal.aborted) {
          setError(err);
          setLoading(false);
        }
      }
    })();

    return () => controller.abort();
  }, [enabled, tick]);

  const serverMap = useMemo(() => {
    const map = new Map<string, ServerRow>();
    for (const s of servers) {
      map.set(s.id, s);
    }
    return map;
  }, [servers]);

  return {
    servers,
    serverMap,
    loading,
    error,
    hasMore,
    lastUpdated,
    reload,
  };
}
