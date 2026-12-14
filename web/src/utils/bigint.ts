const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'] as const;
const KIB = 1024n;
const NS_PER_CORE_HOUR = 3_600_000_000_000n;

/**
 * Strictly parses a non-negative decimal integer string into BigInt.
 * Returns null if missing or invalid so callers can distinguish null from real zero.
 */
export function parseBigIntStrict(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  if (!/^[0-9]+$/.test(trimmed)) {
    return null;
  }
  return BigInt(trimmed);
}

/**
 * Parses a decimal string into BigInt, returning 0n only when the field is absent/invalid
 * in contexts where accumulation explicitly skips nulls or defaults.
 */
export function parseBigIntOrZero(value: string | null | undefined): bigint {
  return parseBigIntStrict(value) ?? 0n;
}

/**
 * Exact BigInt comparison for sorting numeric string columns without Number precision loss.
 */
export function compareBigIntStrings(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const va = parseBigIntStrict(a);
  const vb = parseBigIntStrict(b);
  if (va === null && vb === null) return 0;
  if (va === null) return -1;
  if (vb === null) return 1;
  if (va < vb) return -1;
  if (va > vb) return 1;
  return 0;
}

export function compareBigInts(a: bigint, b: bigint): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Sums an iterable of BigInt values with full arbitrary precision.
 */
export function sumBigInts(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const v of values) {
    total += v;
  }
  return total;
}

function formatRoundedBigIntUnit(
  abs: bigint,
  divisor: bigint,
  decimals: number,
  negative: boolean,
  unit: string,
): string {
  const scale = 10n ** BigInt(decimals);
  // Round half up using BigInt integer division
  const scaled = (abs * scale * 2n + divisor) / (divisor * 2n);
  const whole = scaled / scale;
  const frac = (scaled % scale).toString().padStart(decimals, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac} ${unit}`;
}

/**
 * Formats an exact BigInt byte count into human-readable IEC units (B, KiB, MiB, GiB, TiB, PiB, EiB)
 * using BigInt arithmetic so integers beyond Number.MAX_SAFE_INTEGER never lose precision.
 */
export function formatBytesBigInt(
  value: bigint | string | null | undefined,
  decimals = 2,
): string {
  const bytes = typeof value === 'bigint' ? value : parseBigIntStrict(value);
  if (bytes === null) {
    return '—';
  }
  if (bytes === 0n) {
    return '0 B';
  }

  const negative = bytes < 0n;
  const abs = negative ? -bytes : bytes;

  let unitIndex = 0;
  let divisor = 1n;
  while (unitIndex < BYTE_UNITS.length - 1 && abs >= divisor * KIB) {
    divisor *= KIB;
    unitIndex += 1;
  }

  if (unitIndex === 0) {
    return `${negative ? '-' : ''}${abs.toString()} B`;
  }

  return formatRoundedBigIntUnit(abs, divisor, decimals, negative, BYTE_UNITS[unitIndex]);
}

/**
 * Formats an exact BigInt byte count in fixed TiB units (e.g. "0.00 TiB", "1.25 TiB")
 * reusing the same BigInt half-up rounding logic.
 */
export function formatBytesTiBBigInt(
  value: bigint | string | null | undefined,
  decimals = 2,
): string {
  const bytes = typeof value === 'bigint' ? value : parseBigIntStrict(value);
  if (bytes === null) {
    return '—';
  }
  const negative = bytes < 0n;
  const abs = negative ? -bytes : bytes;
  return formatRoundedBigIntUnit(abs, KIB ** 4n, decimals, negative, 'TiB');
}

/**
 * Formats exact BigInt with thousands separators (e.g. "1,234,567,890 B") for tooltips & detail views.
 */
export function formatExactBytes(value: bigint | string | null | undefined): string {
  const bytes = typeof value === 'bigint' ? value : parseBigIntStrict(value);
  if (bytes === null) {
    return '—';
  }
  const str = bytes.toString();
  const sign = str.startsWith('-') ? '-' : '';
  const digits = sign ? str.slice(1) : str;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${grouped} B`;
}

/**
 * Formats exact integer counter (like send_ops / recv_ops / events) with thousands separators.
 */
export function formatExactCount(value: bigint | string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return '—';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value.toLocaleString('en-US') : '—';
  }
  const parsed = typeof value === 'bigint' ? value : parseBigIntStrict(value);
  if (parsed === null) {
    return '—';
  }
  const str = parsed.toString();
  const sign = str.startsWith('-') ? '-' : '';
  const digits = sign ? str.slice(1) : str;
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

/**
 * Formats a floating-point byte value (e.g. average_memory_used_bytes or decimal average_bytes string).
 */
export function formatBytesFloat(
  value: number | string | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  // If it's a pure integer string, prefer exact BigInt formatter
  if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
    return formatBytesBigInt(value, decimals);
  }
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    return '—';
  }
  if (num === 0) {
    return '0 B';
  }
  const negative = num < 0;
  let abs = Math.abs(num);
  let unitIndex = 0;
  while (unitIndex < BYTE_UNITS.length - 1 && abs >= 1024) {
    abs /= 1024;
    unitIndex += 1;
  }
  if (unitIndex === 0) {
    return `${negative ? '-' : ''}${Math.round(abs)} B`;
  }
  return `${negative ? '-' : ''}${abs.toFixed(decimals)} ${BYTE_UNITS[unitIndex]}`;
}

/**
 * Converts a BigInt byte count into an approximate scaled Number ONLY for ECharts plotting.
 */
export function bigIntBytesToUnitNumber(
  value: bigint | string | null | undefined,
  unitPower: 0 | 1 | 2 | 3 | 4 = 3, // default GiB (1024^3)
): number {
  const bytes = typeof value === 'bigint' ? value : parseBigIntStrict(value);
  if (bytes === null) {
    return 0;
  }
  const divisor = KIB ** BigInt(unitPower);
  const precision = 10_000n;
  const scaled = (bytes * precision) / divisor;
  return Number(scaled) / 10_000;
}

/**
 * Picks an appropriate chart unit (B, KiB, MiB, GiB, TiB) for a set of BigInt byte values.
 */
export function pickByteChartUnit(values: bigint[]): {
  unit: 'B' | 'KiB' | 'MiB' | 'GiB' | 'TiB';
  power: 0 | 1 | 2 | 3 | 4;
} {
  let maxVal = 0n;
  for (const v of values) {
    if (v > maxVal) maxVal = v;
  }
  if (maxVal >= KIB ** 4n) return { unit: 'TiB', power: 4 };
  if (maxVal >= KIB ** 3n) return { unit: 'GiB', power: 3 };
  if (maxVal >= KIB ** 2n) return { unit: 'MiB', power: 2 };
  if (maxVal >= KIB) return { unit: 'KiB', power: 1 };
  return { unit: 'B', power: 0 };
}

/**
 * Converts nanosecond CPU time (decimal string or BigInt) into Core·h using BigInt scaling.
 */
export function nsToCoreHours(value: bigint | string | null | undefined): number | null {
  const ns = typeof value === 'bigint' ? value : parseBigIntStrict(value);
  if (ns === null) {
    return null;
  }
  const precision = 1_000_000n;
  const scaled = (ns * precision) / NS_PER_CORE_HOUR;
  return Number(scaled) / 1_000_000;
}

/**
 * Formats CPU nanoseconds directly into Core·h with fixed precision.
 */
export function formatNsAsCoreHours(
  value: bigint | string | null | undefined,
  decimals = 3,
): string {
  const hours = nsToCoreHours(value);
  if (hours === null) {
    return '—';
  }
  return `${hours.toFixed(decimals)} Core·h`;
}

/**
 * Formats CPU nanoseconds into seconds (e.g. for per-minute process windows).
 */
export function formatNsAsSeconds(
  value: bigint | string | null | undefined,
  decimals = 2,
): string {
  const ns = typeof value === 'bigint' ? value : parseBigIntStrict(value);
  if (ns === null) {
    return '—';
  }
  const scaled = (ns * 1000n) / 1_000_000_000n;
  return `${(Number(scaled) / 1000).toFixed(decimals)} s`;
}

export function formatDecimal(
  value: number | null | undefined,
  decimals = 2,
  suffix = '',
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return `${value.toFixed(decimals)}${suffix ? ` ${suffix}` : ''}`;
}

export function formatPercent(value: number | null | undefined, decimals = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return `${value.toFixed(decimals)}%`;
}
