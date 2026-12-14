import type { CoverageSegment, TimePreset } from '../api/types';
import { DEFAULT_LOCALE, type Locale, type MessageKey, translate } from '../i18n';

export const PANEL_TIMEZONE = 'Asia/Shanghai';
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const NATURAL_PRESET_DAYS = { today: 1, '7d': 7, '30d': 30, '90d': 90 };

export const QUICK_TIME_PRESETS = ['today', '7d', '30d', '90d', 'all'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Converts a UTC epoch ms timestamp into Beijing (UTC+8) calendar components.
 */
function toBeijingParts(epochMs: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const shifted = new Date(epochMs + SHANGHAI_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

/**
 * Formats an epoch ms timestamp as RFC3339 in Asia/Shanghai (+08:00).
 */
export function formatBeijingRFC3339(epochMs: number): string {
  const p = toBeijingParts(epochMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}+08:00`;
}

/**
 * Formats an ISO/RFC3339 string or Date into "YYYY-MM-DD HH:mm:ss" in Beijing time (Asia/Shanghai).
 */
export function formatBeijingDateTime(
  iso: string | Date | null | undefined,
  includeSeconds = true,
): string {
  if (!iso) return '—';
  const epochMs = typeof iso === 'string' ? Date.parse(iso) : iso.getTime();
  if (!Number.isFinite(epochMs)) return typeof iso === 'string' ? iso : '—';
  const p = toBeijingParts(epochMs);
  const datePart = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
  const timePart = includeSeconds
    ? `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`
    : `${pad2(p.hour)}:${pad2(p.minute)}`;
  return `${datePart} ${timePart}`;
}

/**
 * Short chart axis label in Beijing time ("MM-DD HH:mm").
 */
export function formatBeijingShort(iso: string): string {
  const epochMs = Date.parse(iso);
  if (!Number.isFinite(epochMs)) return iso;
  const p = toBeijingParts(epochMs);
  return `${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * Formats an ISO/RFC3339 string into an editable Beijing string ("YYYY-MM-DDTHH:mm")
 * suitable for `<input type="datetime-local">` or direct text editing.
 */
export function isoToBeijingInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const epochMs = Date.parse(iso);
  if (!Number.isFinite(epochMs)) return '';
  const p = toBeijingParts(epochMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * Parses a directly edited Beijing datetime string into RFC3339 with +08:00 offset.
 * Accepts:
 *   - "YYYY-MM-DDTHH:mm"
 *   - "YYYY-MM-DDTHH:mm:ss"
 *   - "YYYY-MM-DD HH:mm"
 *   - "YYYY-MM-DD HH:mm:ss"
 *   - Full RFC3339 with timezone offset or Z (normalized to +08:00)
 * Returns null if invalid.
 */
export function parseBeijingInputToRFC3339(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Match explicit timezone RFC3339 first
  if (/(Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? formatBeijingRFC3339(ms) : null;
  }

  // Match local Beijing time "YYYY-MM-DD[T ]HH:mm(:ss)?"
  const match = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/,
  );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  // Verify calendar validity (e.g. reject Feb 30)
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - SHANGHAI_OFFSET_MS;
  const check = toBeijingParts(utcMs);
  if (
    check.year !== year ||
    check.month !== month ||
    check.day !== day ||
    check.hour !== hour ||
    check.minute !== minute ||
    check.second !== second
  ) {
    return null;
  }

  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${pad2(second)}+08:00`;
}

/**
 * Computes the Beijing natural-day half-open range [start, end) corresponding to a preset,
 * for displaying in the editable start/end inputs when a preset is active.
 * - Natural-day presets include today and end at tomorrow 00:00.
 * - 24h: rolling [now - 24h, now)
 * - all: returns { start: '', end: '' } (retention range is determined by Panel API)
 */
export function computePresetBeijingRange(
  preset: TimePreset,
  nowMs: number = Date.now(),
): { start: string; end: string } {
  if (preset === 'all') {
    return { start: '', end: '' };
  }
  if (preset === '24h') {
    const endMs = Math.floor(nowMs / 60_000) * 60_000;
    const startMs = endMs - DAY_MS;
    return {
      start: formatBeijingRFC3339(startMs),
      end: formatBeijingRFC3339(endMs),
    };
  }

  const p = toBeijingParts(nowMs);
  const todayMidnightMs =
    Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0) - SHANGHAI_OFFSET_MS;
  const tomorrowMidnightMs = todayMidnightMs + DAY_MS;
  const daysBack = NATURAL_PRESET_DAYS[preset] - 1;
  const startMidnightMs = todayMidnightMs - daysBack * DAY_MS;

  return {
    start: formatBeijingRFC3339(startMidnightMs),
    end: formatBeijingRFC3339(tomorrowMidnightMs),
  };
}

/**
 * Validates that a custom start/end pair is valid and strictly start < end.
 */
export function validateCustomTimeRange(
  startRfc3339: string | null,
  endRfc3339: string | null,
  locale: Locale = DEFAULT_LOCALE,
): { valid: boolean; error?: string; errorKey?: MessageKey } {
  if (!startRfc3339 || !endRfc3339) {
    const errorKey: MessageKey = 'time.validation.missingBoth';
    return { valid: false, errorKey, error: translate(locale, errorKey) };
  }
  const startMs = Date.parse(startRfc3339);
  const endMs = Date.parse(endRfc3339);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    const errorKey: MessageKey = 'time.validation.invalidFormat';
    return { valid: false, errorKey, error: translate(locale, errorKey) };
  }
  if (startMs >= endMs) {
    const errorKey: MessageKey = 'time.validation.startBeforeEnd';
    return { valid: false, errorKey, error: translate(locale, errorKey) };
  }
  return { valid: true };
}

/**
 * Floors an RFC3339 timestamp to the start of its hour in Beijing time, or ceils end to next hour.
 */
export function alignRangeToWholeHours(
  startIso: string,
  endIso: string,
): { start: string; end: string } | null {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const hourMs = 3_600_000;
  const alignedStart = Math.floor(startMs / hourMs) * hourMs;
  const alignedEnd = Math.ceil(endMs / hourMs) * hourMs;
  return {
    start: formatBeijingRFC3339(alignedStart),
    end: formatBeijingRFC3339(alignedEnd <= alignedStart ? alignedStart + hourMs : alignedEnd),
  };
}

/**
 * Inspects coverage[] to determine whether raw detail records are retained at all.
 */
export function analyzeCoverage(coverage?: CoverageSegment[]): {
  hasDetail: boolean;
  hasHourly: boolean;
  hasUnavailable: boolean;
  detailUnavailableOnly: boolean;
} {
  if (!coverage || coverage.length === 0) {
    return {
      hasDetail: false,
      hasHourly: false,
      hasUnavailable: false,
      detailUnavailableOnly: false,
    };
  }
  const hasDetail = coverage.some((c) => c.source === 'detail');
  const hasHourly = coverage.some((c) => c.source === 'hourly');
  const hasUnavailable = coverage.some((c) => c.source === 'unavailable');
  return {
    hasDetail,
    hasHourly,
    hasUnavailable,
    detailUnavailableOnly: !hasDetail && (hasHourly || hasUnavailable),
  };
}

export function presetLabel(
  preset: TimePreset | 'custom',
  locale: Locale = DEFAULT_LOCALE,
): string {
  switch (preset) {
    case 'today':
      return translate(locale, 'time.preset.today');
    case '24h':
      return translate(locale, 'time.preset.24h');
    case '7d':
      return translate(locale, 'time.preset.7d');
    case '30d':
      return translate(locale, 'time.preset.30d');
    case '90d':
      return translate(locale, 'time.preset.90d');
    case 'all':
      return translate(locale, 'time.preset.all');
    case 'custom':
      return translate(locale, 'time.preset.custom');
  }
}
