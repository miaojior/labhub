import type { ServerRow, UserCandidateRow } from '../api/types';
import { DEFAULT_LOCALE, type Locale, translate } from '../i18n';

export interface UserIdentityLike {
  server_id?: string | null;
  uid?: number | null;
  username?: string | null;
}

/**
 * Formats user identity according to ICPS cross-server rules:
 * - Resolved username with UID: "alice (UID 1001)"
 * - Cross-server merged username (uid === null): "alice"
 * - Unresolved username: "UID 1001" (with server display name when server_id is present)
 */
export function formatUserIdentity(
  row: UserIdentityLike,
  serverMap?: Map<string, ServerRow>,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const hasName = typeof row.username === 'string' && row.username.trim().length > 0;
  const hasUid = typeof row.uid === 'number';
  const serverLabel =
    row.server_id && serverMap?.get(row.server_id)?.display_name
      ? serverMap.get(row.server_id)!.display_name
      : row.server_id
        ? translate(locale, 'common.serverFallback', { id: row.server_id })
        : null;

  if (hasName && hasUid) {
    return `${row.username} (UID ${row.uid})`;
  }
  if (hasName) {
    return serverLabel ? `${row.username} (${serverLabel})` : `${row.username}`;
  }
  if (hasUid) {
    return serverLabel ? `UID ${row.uid} @ ${serverLabel}` : `UID ${row.uid}`;
  }
  return translate(locale, 'common.unknownUser');
}

export function formatServerName(
  serverId: string | null | undefined,
  serverMap?: Map<string, ServerRow>,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (!serverId) return translate(locale, 'common.crossServerMerged');
  const server = serverMap?.get(serverId);
  if (server) {
    return server.display_name || translate(locale, 'common.serverFallback', { id: server.id });
  }
  return translate(locale, 'common.serverFallback', { id: serverId });
}

/**
 * Stable selection key for a user candidate from /api/v1/users.
 * - If uid is present: "uid:<uid>" (submittable via repeated `uid` query param)
 * - If uid is null and username is present (cross-server merged): "name:<username>"
 */
export function getUserCandidateKey(candidate: UserCandidateRow): string {
  if (typeof candidate.uid === 'number') {
    return `uid:${candidate.uid}`;
  }
  if (candidate.username) {
    return `name:${candidate.username}`;
  }
  return `unknown:${candidate.server_id ?? 'none'}`;
}

export function isDefaultSelectedUid(uid: number): boolean {
  return uid === 0 || uid >= 1000;
}
