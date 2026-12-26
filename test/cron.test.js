import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCron } from '../src/cron.js';
import { createSchedule, parseDuration } from '../src/schedule.js';

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const local = (ms) => { const d = new Date(ms); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };

test('finds the next matching minute in local time', () => {
  assert.deepEqual(local(parseCron('*/15 * * * *').next(at(2026, 3, 4, 10, 7))), [2026, 3, 4, 10, 15]);
  assert.deepEqual(local(parseCron('*/15 * * * *').next(at(2026, 3, 4, 10, 15))), [2026, 3, 4, 10, 30]);
  assert.deepEqual(local(parseCron('0 9 * * mon-fri').next(at(2026, 3, 6, 9, 0))), [2026, 3, 9, 9, 0]);
  assert.deepEqual(local(parseCron('30 2 1 * *').next(at(2026, 12, 15))), [2027, 1, 1, 2, 30]);
  assert.deepEqual(local(parseCron('@daily').next(at(2026, 2, 28, 23, 59))), [2026, 3, 1, 0, 0]);
  assert.deepEqual(local(parseCron('0 0 29 feb *').next(at(2026, 1, 1))), [2028, 2, 29, 0, 0]);
  assert.deepEqual(local(parseCron('5,10 4-5/1 * jan,jul sun').next(at(2026, 6, 30))), [2026, 7, 5, 4, 5]);
});

test('treats 7 as Sunday and either day field as a match when both are set', () => {
  assert.deepEqual(local(parseCron('0 12 * * 7').next(at(2026, 3, 2))), [2026, 3, 8, 12, 0]);
  // the 13th or a Friday, whichever comes first
  assert.deepEqual(local(parseCron('0 0 13 * fri').next(at(2026, 3, 1))), [2026, 3, 6, 0, 0]);
});

test('returns null when no date can match', () => {
  assert.equal(parseCron('0 0 30 2 *').next(at(2026, 1, 1)), null);
});

test('rejects malformed expressions', () => {
  for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '5-1 * * * *', '*/0 * * * *', 'a * * * *', '1/2/3 * * * *']) {
    assert.throws(() => parseCron(bad), Error, bad);
  }
});

test('parses durations and builds schedules', () => {
  assert.equal(parseDuration('250ms'), 250);
  assert.equal(parseDuration('30s'), 30_000);
  assert.equal(parseDuration('5m'), 300_000);
  assert.equal(parseDuration(1200), 1200);
  assert.throws(() => parseDuration('soon'));
  assert.throws(() => parseDuration(-1));

  const every = createSchedule({ every: '10s' }, 1_000);
  assert.equal(every.text, 'every 10s');
  assert.equal(every.next(1_000), 11_000);
  assert.equal(every.next(11_000), 21_000);
  assert.equal(every.next(45_500), 51_000); // a late wake takes the next slot ahead
  assert.equal(createSchedule({}).next(0), null);
  assert.equal(createSchedule({ cron: '@hourly' }).text, 'cron @hourly');
  assert.throws(() => createSchedule({ every: '10s', cron: '* * * * *' }));
  assert.throws(() => createSchedule({ every: '500ms' }));
});

test('clock changes neither repeat nor invent a run', async () => {
  const { execFileSync } = await import('node:child_process');
  const code = `
    const { parseCron } = await import(${JSON.stringify(new URL('../src/cron.js', import.meta.url).href)});
    const fmt = (t) => new Date(t).toString().slice(4, 21);
    const back = parseCron('30 1 * * *');
    const first = back.next(new Date(2026, 10, 1, 0, 0).getTime());
    const forward = parseCron('30 2 * * *');
    console.log(JSON.stringify([fmt(first), fmt(back.next(first)), fmt(forward.next(new Date(2026, 2, 8, 0, 0).getTime()))]));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out), ['Nov 01 2026 01:30', 'Nov 02 2026 01:30', 'Mar 09 2026 02:30']);
});
