import { parseCron } from './cron.js';

const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** "250ms", "30s", "5m", "2h", "1d" or a whole number of milliseconds. */
export function parseDuration(value, label = 'duration') {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  const match = typeof value === 'string' ? /^\s*(\d{1,9})\s*(ms|s|m|h|d)\s*$/.exec(value) : null;
  if (!match) throw new Error(`${label} must be milliseconds or a duration such as "30s", "5m" or "1h"`);
  return Number(match[1]) * UNITS[match[2]];
}

export function formatDuration(ms) {
  for (const [unit, size] of [['d', 86_400_000], ['h', 3_600_000], ['m', 60_000], ['s', 1000]]) {
    if (ms >= size && ms % size === 0) return `${ms / size}${unit}`;
  }
  return `${ms}ms`;
}

/**
 * A job's schedule: { kind, text, next(afterMs) }. `every` slots are counted
 * from `origin` (when the scheduler started), so they do not drift when a
 * run is late; a late scheduler takes the next slot that is still ahead.
 */
export function createSchedule({ every, cron } = {}, origin = 0) {
  if (every !== undefined && cron !== undefined) throw new Error('A job has either every or cron, not both');
  if (every !== undefined) {
    const interval = parseDuration(every, 'every');
    if (interval < 1000 || interval > 366 * 86_400_000) throw new Error('every must be between 1s and 366d');
    return {
      kind: 'every',
      text: `every ${formatDuration(interval)}`,
      intervalMs: interval,
      next(afterMs) {
        const slots = Math.floor((afterMs - origin) / interval) + 1;
        return origin + Math.max(1, slots) * interval;
      },
    };
  }
  if (cron !== undefined) {
    const parsed = parseCron(cron);
    return { kind: 'cron', text: `cron ${parsed.expression}`, expression: parsed.expression, next: parsed.next };
  }
  return { kind: 'manual', text: 'manual', next: () => null };
}
