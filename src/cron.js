// Five-field cron expressions, evaluated in the machine's local time:
//
//   minute  hour  day-of-month  month  day-of-week
//   0-59    0-23  1-31          1-12   0-7 (0 and 7 are Sunday)
//
// Each field takes *, a number, a range a-b, a list a,b,c and a step */n or
// a-b/n. Months and days also take English names (jan, mon). As in Vixie
// cron, when both day fields are restricted a day matches if either does.
// When clocks change, a time that is skipped does not run that day, and a
// time that happens twice runs once.

const MACROS = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const FIELDS = [
  { label: 'minute', min: 0, max: 59 },
  { label: 'hour', min: 0, max: 23 },
  { label: 'day of month', min: 1, max: 31 },
  { label: 'month', min: 1, max: 12, names: MONTHS, offset: 1 },
  { label: 'day of week', min: 0, max: 7, names: DAYS, offset: 0 },
];

function number(text, field) {
  const lower = text.toLowerCase();
  if (field.names) {
    const index = field.names.indexOf(lower);
    if (index >= 0) return index + field.offset;
  }
  if (!/^\d{1,2}$/.test(text)) throw new Error(`Invalid ${field.label}: ${text}`);
  const value = Number(text);
  if (value < field.min || value > field.max) throw new Error(`${field.label} must be between ${field.min} and ${field.max}: ${text}`);
  return value;
}

function parseField(text, field) {
  const values = new Set();
  for (const part of text.split(',')) {
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined || !range) throw new Error(`Invalid ${field.label}: ${part}`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d{1,2}$/.test(stepText) || Number(stepText) < 1) throw new Error(`Invalid step in ${field.label}: ${part}`);
      step = Number(stepText);
    }
    let low; let high;
    if (range === '*') { low = field.min; high = field.max; }
    else if (range.includes('-')) {
      const [a, b, more] = range.split('-');
      if (more !== undefined) throw new Error(`Invalid ${field.label}: ${part}`);
      low = number(a, field); high = number(b, field);
      if (low > high) throw new Error(`Range runs backwards in ${field.label}: ${part}`);
    } else {
      low = number(range, field);
      high = stepText === undefined ? low : field.max;
    }
    for (let v = low; v <= high; v += step) values.add(v);
  }
  return values;
}

/**
 * Parses a cron expression. Returns { expression, next(afterMs) }, where
 * next gives the first matching minute strictly after `afterMs`, or null if
 * none falls within the next eight years (such as 30 February).
 */
export function parseCron(expression) {
  if (typeof expression !== 'string' || !expression.trim()) throw new Error('A cron expression is required');
  const source = MACROS[expression.trim().toLowerCase()] ?? expression.trim();
  const parts = source.split(/\s+/);
  if (parts.length !== 5) throw new Error('A cron expression has five fields: minute hour day-of-month month day-of-week');
  const [minutes, hours, dom, months, dow] = parts.map((part, i) => parseField(part, FIELDS[i]));
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  const domStar = parts[2].startsWith('*');
  const dowStar = parts[4].startsWith('*');

  function dayMatches(date) {
    const inMonth = dom.has(date.getDate());
    const inWeek = dow.has(date.getDay());
    if (domStar && dowStar) return true;
    if (domStar) return inWeek;
    if (dowStar) return inMonth;
    return inMonth || inWeek;
  }

  function next(afterMs) {
    const date = new Date(afterMs);
    date.setSeconds(0, 0);
    date.setTime(date.getTime() + 60_000);
    const limit = afterMs + 8 * 366 * 86_400_000;
    while (date.getTime() <= limit) {
      if (!months.has(date.getMonth() + 1)) {
        date.setMonth(date.getMonth() + 1, 1);
        date.setHours(0, 0, 0, 0);
        continue;
      }
      if (!dayMatches(date)) {
        date.setDate(date.getDate() + 1);
        date.setHours(0, 0, 0, 0);
        continue;
      }
      if (!hours.has(date.getHours())) {
        date.setMinutes(0, 0, 0);
        date.setTime(date.getTime() + 3_600_000);
        continue;
      }
      // The hour repeated when clocks go back runs once, not twice.
      const hourEarlier = new Date(date.getTime() - 3_600_000);
      if (!minutes.has(date.getMinutes()) || (hourEarlier.getHours() === date.getHours() && hourEarlier.getDate() === date.getDate())) {
        date.setTime(date.getTime() + 60_000);
        continue;
      }
      return date.getTime();
    }
    return null;
  }

  return { expression: expression.trim(), next };
}
