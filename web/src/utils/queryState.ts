import type {
  AddressScope,
  TimePreset,
  TimeQueryParams,
  UserFilterQueryParams,
  UserMode,
} from '../api/types';
import { QUICK_TIME_PRESETS } from './time';

export interface SharedFilterState {
  servers: string[];
  userMode: UserMode;
  uids: number[];
  username: string;
  timeMode: 'preset' | 'custom';
  preset: TimePreset;
  start: string;
  end: string;
  scope: AddressScope;
}

const VALID_PRESETS = new Set<TimePreset>([...QUICK_TIME_PRESETS, '24h']);
const VALID_USER_MODES = new Set<UserMode>(['default', 'all', 'selected']);
const VALID_SCOPES = new Set<AddressScope>(['public', 'reserved', 'all']);

export const DEFAULT_SHARED_FILTERS: SharedFilterState = {
  servers: [],
  userMode: 'default',
  uids: [],
  username: '',
  timeMode: 'preset',
  preset: '7d',
  start: '',
  end: '',
  scope: 'public',
};

/**
 * Parses URLSearchParams into SharedFilterState.
 * Never persists or reads sensitive fields like process cmdline.
 */
export function parseSharedFiltersFromSearch(search: URLSearchParams): SharedFilterState {
  const servers = search
    .getAll('server')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => /^[0-9]+$/.test(v));

  const uniqueServers = Array.from(new Set(servers));

  const rawUsername = (search.get('username') ?? '').trim();
  const rawUids = search
    .getAll('uid')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => /^[0-9]+$/.test(v))
    .map((v) => Number(v))
    .filter((n) => Number.isSafeInteger(n) && n >= 0 && n <= 4294967295);
  const uniqueUids = Array.from(new Set(rawUids));

  const rawUserMode = search.get('user_mode') as UserMode | null;
  let userMode: UserMode = 'default';
  if (rawUserMode && VALID_USER_MODES.has(rawUserMode)) {
    userMode = rawUserMode;
  } else if (uniqueUids.length > 0 && !rawUsername) {
    userMode = 'selected';
  }

  const rawStart = (search.get('start') ?? '').trim();
  const rawEnd = (search.get('end') ?? '').trim();
  const rawPreset = search.get('preset') as TimePreset | null;

  let timeMode: 'preset' | 'custom' = 'preset';
  let preset: TimePreset = '7d';
  let start = '';
  let end = '';

  if (rawStart && rawEnd && !rawPreset) {
    timeMode = 'custom';
    start = rawStart;
    end = rawEnd;
  } else if (rawPreset && VALID_PRESETS.has(rawPreset)) {
    timeMode = 'preset';
    preset = rawPreset;
  }

  const rawScope = search.get('scope') as AddressScope | null;
  const scope: AddressScope = rawScope && VALID_SCOPES.has(rawScope) ? rawScope : 'public';

  return {
    servers: uniqueServers,
    userMode,
    uids: uniqueUids,
    username: rawUsername,
    timeMode,
    preset,
    start,
    end,
    scope,
  };
}

/**
 * Serializes SharedFilterState into URLSearchParams while preserving page-specific params
 * (such as tab, ip, gpu_id) and omitting default redundant values where safe.
 */
export function writeSharedFiltersToSearch(
  filters: SharedFilterState,
  existing?: URLSearchParams,
): URLSearchParams {
  const next = new URLSearchParams(existing);
  next.delete('server');
  next.delete('user_mode');
  next.delete('uid');
  next.delete('username');
  next.delete('preset');
  next.delete('start');
  next.delete('end');
  next.delete('scope');

  for (const id of filters.servers) {
    next.append('server', id);
  }

  if (filters.username.trim()) {
    next.set('username', filters.username.trim());
  } else if (filters.userMode === 'selected') {
    next.set('user_mode', 'selected');
    for (const uid of filters.uids) {
      next.append('uid', String(uid));
    }
  } else if (filters.userMode !== 'default') {
    next.set('user_mode', filters.userMode);
  }

  if (filters.timeMode === 'custom' && filters.start && filters.end) {
    next.set('start', filters.start);
    next.set('end', filters.end);
  } else if (filters.preset !== '7d') {
    next.set('preset', filters.preset);
  }

  if (filters.scope !== 'public') {
    next.set('scope', filters.scope);
  }

  return next;
}

/**
 * Builds OpenAPI-compliant time query params:
 * - Preset mode: `{ preset }` (no start/end)
 * - Custom mode: `{ start, end }` (no preset)
 */
export function toApiTimeParams(filters: SharedFilterState): TimeQueryParams {
  if (filters.timeMode === 'custom' && filters.start && filters.end) {
    return {
      start: filters.start,
      end: filters.end,
    };
  }
  return {
    preset: filters.preset,
  };
}

/**
 * Builds OpenAPI-compliant user filter params:
 * - Exact historical `username` is sent independently of `user_mode` and `uid` per OpenAPI spec.
 * - Cleared selection: `user_mode=selected` with omitted `uid` (returns empty rows, never becomes all).
 * - Selected UIDs: `user_mode=selected` with repeated `uid`.
 * - Default/All: `user_mode=default|all`.
 */
export function toApiUserParams(filters: SharedFilterState): UserFilterQueryParams {
  const trimmedUsername = filters.username.trim();
  if (trimmedUsername) {
    return { username: trimmedUsername };
  }
  if (filters.userMode === 'selected') {
    if (filters.uids.length === 0) {
      return { user_mode: 'selected' };
    }
    return { user_mode: 'selected', uid: filters.uids };
  }
  return { user_mode: filters.userMode };
}

/**
 * Preserves shared cross-page filter query parameters when navigating between resource pages.
 */
export function buildNavigationSearch(
  filters: SharedFilterState,
  extra?: Record<string, string | undefined>,
): string {
  const params = writeSharedFiltersToSearch(filters);
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined && value !== '') {
        params.set(key, value);
      }
    }
  }
  const str = params.toString();
  return str ? `?${str}` : '';
}
