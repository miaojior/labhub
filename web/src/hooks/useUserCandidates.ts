import { useEffect, useMemo, useState } from 'react';
import { apiClient, isAbortError } from '../api/client';
import type { TimeQueryParams, UserCandidateRow } from '../api/types';

export interface UserCandidatesState {
  candidates: UserCandidateRow[];
  loading: boolean;
  error: unknown;
  hasMore: boolean;
}

/**
 * Fetches /api/v1/users strictly by server_id and time range, independent of address scope.
 */
export function useUserCandidates(
  servers: string[],
  timeParams: TimeQueryParams,
  enabled = true,
  refreshKey = 0,
): UserCandidatesState {
  const [candidates, setCandidates] = useState<UserCandidateRow[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<unknown>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);

  const serverKey = useMemo(() => servers.join(','), [servers]);
  const timeKey = useMemo(
    () => `${timeParams.preset ?? ''}|${timeParams.start ?? ''}|${timeParams.end ?? ''}`,
    [timeParams.preset, timeParams.start, timeParams.end],
  );

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const serverIds = serverKey ? serverKey.split(',') : undefined;
    const query: TimeQueryParams & { server_id?: string[]; limit: number } = {
      ...timeParams,
      server_id: serverIds,
      limit: 1000,
    };

    apiClient
      .listUsers(query, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setCandidates(res.rows);
        setHasMore(res.next_offset !== undefined);
        setLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        if (controller.signal.aborted) return;
        setError(err);
        setLoading(false);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, serverKey, timeKey, refreshKey]);

  return { candidates, loading, error, hasMore };
}
