import type { TrendBucket, TrendGranularity } from '../api/types';
import { DEFAULT_LOCALE, type Locale, type MessageKey, translate } from '../i18n';
import type { SharedFilterState } from './queryState';
import { computePresetBeijingRange, formatBeijingRFC3339 } from './time';

const hourMs = 3_600_000;
const beijingOffset = 8 * hourMs;
const GRAIN_LABEL_KEYS: Record<TrendGranularity, MessageKey> = {
  hour: 'trend.grain.hour',
  '6h': 'trend.grain.6h',
  day: 'trend.grain.day',
  week: 'trend.grain.week',
  month: 'trend.grain.month',
  year: 'trend.grain.year',
};

export function trendGrainLabel(rows: TrendBucket[], locale: Locale = DEFAULT_LOCALE): string {
  const grain = rows[0]?.granularity;
  return translate(locale, grain ? GRAIN_LABEL_KEYS[grain] : 'trend.grain.selected');
}

export function trendKey(iso: string | undefined): string {
  const ms = Date.parse(iso ?? '');
  return Number.isFinite(ms) ? formatBeijingRFC3339(ms) : '';
}

function nextBucket(ms: number, grain: TrendGranularity): number {
  switch (grain) {
    case 'hour': return ms + hourMs;
    case '6h': return ms + 6 * hourMs;
    case 'day': return ms + 24 * hourMs;
    case 'week': return ms + 168 * hourMs;
    case 'month':
    case 'year': {
      const local = new Date(ms + beijingOffset);
      local.setUTCMonth(local.getUTCMonth() + (grain === 'month' ? 1 : 12));
      return local.getTime() - beijingOffset;
    }
  }
}

export function buildTrendTimeline(keys: string[], rows: TrendBucket[]): string[] {
  const observed = [...new Set(keys)].sort();
  const grain = rows[0]?.granularity ?? 'hour';
  const timeline: string[] = [];
  for (const key of observed) {
    const previous = timeline[timeline.length - 1];
    if (previous) {
      const end = Date.parse(key);
      for (let ms = nextBucket(Date.parse(previous), grain); ms < end; ms = nextBucket(ms, grain)) {
        if (timeline.length >= 150) {
          // The server limits the number of buckets. Keep a gap for inconsistent input.
          timeline.push(formatBeijingRFC3339(ms));
          break;
        }
        timeline.push(formatBeijingRFC3339(ms));
      }
    }
    timeline.push(key);
  }
  return timeline;
}

export function trendLabels(timeline: string[], rows: TrendBucket[]): string[] {
  const grain = rows[0]?.granularity ?? 'hour';
  const spansYears = timeline[0]?.slice(0, 4) !== timeline[timeline.length - 1]?.slice(0, 4);
  return timeline.map((key) => {
    if (grain === 'year') return key.slice(0, 4);
    if (grain === 'month') return key.slice(0, 7);
    const date = key.slice(spansYears ? 0 : 5, 10);
    return grain === 'hour' || grain === '6h' ? `${date} ${key.slice(11, 16)}` : date;
  });
}

export function trendPointRange(rows: TrendBucket[], key: string, filters: SharedFilterState) {
  const row = rows.find((entry) => trendKey(entry.bucket_start) === key);
  if (!row?.bucket_start || !row.bucket_end) return null;
  const bounds = filters.timeMode === 'custom' ? filters : computePresetBeijingRange(filters.preset);
  const start = bounds.start ? Math.max(Date.parse(row.bucket_start), Date.parse(bounds.start)) : Date.parse(row.bucket_start);
  const end = bounds.end ? Math.min(Date.parse(row.bucket_end), Date.parse(bounds.end)) : Date.parse(row.bucket_end);
  if (!(start < end)) return null;
  return { timeMode: 'custom' as const, start: formatBeijingRFC3339(start), end: formatBeijingRFC3339(end) };
}
