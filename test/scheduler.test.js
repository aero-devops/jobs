import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkConfig } from '../src/config.js';
import { backoffFor, createScheduler } from '../src/scheduler.js';

const node = process.execPath;
const script = (code) => ['-e', code];
const job = (fields) => checkConfig({ jobs: [{ command: node, ...fields }] }).jobs[0];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await wait(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('a run succeeds, keeps its output and tells the child who it is', async () => {
  const events = [];
  const scheduler = createScheduler({ jobs: [job({ name: 'hello', args: script('console.log(process.env.AERO_JOB, process.env.AERO_RUN, process.env.AERO_ATTEMPT, process.env.AERO_TRIGGER)') })], onEvent: (e) => events.push(e.type) });
  const run = scheduler.run('hello');
  assert.equal(run.state, 'running');
  const done = await until(() => scheduler.get(run.id).state === 'succeeded' && scheduler.get(run.id), 'success');
  assert.equal(done.attempts.length, 1);
  assert.equal(done.attempts[0].exitCode, 0);
  assert.deepEqual(done.attempts[0].lines.map((l) => l.text), [`hello ${run.id} 1 manual`]);
  assert.deepEqual(events, ['started', 'succeeded']);
  assert.equal(scheduler.jobs()[0].last.id, run.id);
  assert.equal(scheduler.jobs()[0].state, 'idle');
});

test('a failing attempt is retried with backoff until one succeeds', async () => {
  const events = [];
  const scheduler = createScheduler({
    jobs: [job({ name: 'flaky', args: script('const n = Number(process.env.AERO_ATTEMPT); console.log("attempt", n); process.exit(n < 3 ? 2 : 0)'), retry: { attempts: 5, backoff: 30, factor: 2 } })],
    onEvent: (e) => events.push(e),
  });
  const { id } = scheduler.run('flaky');
  const run = await until(() => scheduler.get(id).state === 'succeeded' && scheduler.get(id), 'retries');
  assert.deepEqual(run.attempts.map((a) => [a.n, a.state, a.exitCode]), [[1, 'failed', 2], [2, 'failed', 2], [3, 'succeeded', 0]]);
  assert.deepEqual(run.attempts.map((a) => a.lines[0].text), ['attempt 1', 'attempt 2', 'attempt 3']);
  const retries = events.filter((e) => e.type === 'retrying');
  assert.deepEqual(retries.map((e) => e.delayMs), [30, 60]);
  assert.equal(retries[0].reason, 'Exited with code 2');
  // the second attempt waited for its backoff
  assert.ok(run.attempts[1].startedAt - run.attempts[0].endedAt >= 25);
});

test('a run fails once its attempts are spent', async () => {
  const scheduler = createScheduler({ jobs: [job({ name: 'broken', args: script('process.exit(1)'), retry: { attempts: 2, backoff: 0 } })] });
  const { id } = scheduler.run('broken');
  const run = await until(() => scheduler.get(id).state === 'failed' && scheduler.get(id), 'failure');
  assert.equal(run.attempts.length, 2);
  assert.equal(run.reason, 'Exited with code 1');
});

test('a command that cannot start fails the attempt', async () => {
  const scheduler = createScheduler({ jobs: [job({ name: 'missing', command: 'aero-jobs-no-such-command' })] });
  const { id } = scheduler.run('missing');
  const run = await until(() => scheduler.get(id).state === 'failed' && scheduler.get(id), 'spawn failure');
  assert.match(run.reason, /ENOENT|not recognized|cannot find/i);
});

test('cancelling a running run stops its process and does not retry', async () => {
  const scheduler = createScheduler({ jobs: [job({ name: 'long', args: script('console.log("working"); setInterval(() => {}, 1000)'), retry: { attempts: 3, backoff: 0 }, grace: 2000 })] });
  const { id } = scheduler.run('long');
  await until(() => scheduler.get(id).attempts[0]?.pid && scheduler.processes()[0].state === 'running', 'running process');
  const pid = scheduler.get(id).attempts[0].pid;
  await until(() => scheduler.get(id).attempts[0].lines.length, 'live output');
  assert.equal(scheduler.get(id).attempts[0].lines[0].text, 'working');
  await until(() => scheduler.get(id).attempts[0].state === 'running', 'running');
  const result = await scheduler.cancel(id);
  assert.equal(result.state, 'cancelled');
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].state, 'cancelled');
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  await wait(50);
  assert.equal(scheduler.get(id).attempts.length, 1);
  await assert.rejects(scheduler.cancel(id), /already cancelled/);
  assert.deepEqual(scheduler.processes(), [{ name: 'long', state: 'idle', pid: null }]);
});

test('cancelling a run that waits to retry clears the retry', async () => {
  const scheduler = createScheduler({ jobs: [job({ name: 'later', args: script('process.exit(1)'), retry: { attempts: 3, backoff: '10s' } })] });
  const { id } = scheduler.run('later');
  await until(() => scheduler.get(id).state === 'retrying', 'retrying');
  assert.ok(scheduler.get(id).nextAttemptAt > Date.now() + 5000);
  const result = await scheduler.cancel(id);
  assert.equal(result.state, 'cancelled');
  assert.equal(result.attempts.length, 1);
  assert.equal(result.nextAttemptAt, null);
});

test('an attempt past its timeout is stopped, even if it ignores the request', async () => {
  const stubborn = process.platform === 'win32'
    ? 'setInterval(() => {}, 1000)'
    : 'process.on("SIGTERM", () => console.log("ignoring")); setInterval(() => {}, 1000)';
  const scheduler = createScheduler({ jobs: [job({ name: 'slow', args: script(stubborn), timeout: 150, grace: 200 })] });
  const { id } = scheduler.run('slow');
  const run = await until(() => scheduler.get(id).state === 'failed' && scheduler.get(id), 'timeout');
  assert.equal(run.attempts[0].timedOut, true);
  assert.equal(run.reason, 'Timed out after 150ms');
});

test('a scheduled run is skipped or queued while the last one is active', async () => {
  let t = 0;
  const hold = script('setInterval(() => {}, 1000)');
  const scheduler = createScheduler({
    now: () => t,
    timers: false,
    jobs: [job({ name: 'skips', args: hold, every: '10s' }), job({ name: 'queues', args: hold, every: '10s', overlap: 'queue', grace: 0 })],
  });
  scheduler.start();
  assert.deepEqual(scheduler.jobs().map((j) => j.nextAt), [10_000, 10_000]);
  t = 9_999; scheduler.tick();
  assert.deepEqual(scheduler.jobs().map((j) => j.state), ['idle', 'idle']);
  t = 10_000; scheduler.tick();
  assert.deepEqual(scheduler.jobs().map((j) => j.state), ['running', 'running']);
  t = 20_000; scheduler.tick();
  t = 30_000; scheduler.tick();
  const [skips, queues] = scheduler.jobs();
  assert.equal(skips.skipped, 2);
  assert.equal(queues.queued.state, 'queued');
  assert.equal(queues.skipped, 1);
  assert.throws(() => scheduler.run('skips'), /already running/);
  assert.throws(() => scheduler.run('queues'), /already has a run waiting/);

  // When the active run ends, the queued one starts.
  const first = queues.active.id;
  await scheduler.cancel(first);
  const after = scheduler.jobs()[1];
  assert.equal(after.active.id, queues.queued.id);
  assert.equal(after.active.state, 'running');
  await scheduler.stop();
  assert.deepEqual(scheduler.jobs().map((j) => j.state), ['idle', 'idle']);
  assert.ok(scheduler.runs('skips').every((r) => r.state === 'cancelled' && r.reason === 'Jobs stopped'));
});

test('a late wake runs an overdue job once and keeps to its slots', () => {
  let t = 0;
  const started = [];
  const scheduler = createScheduler({
    now: () => t, timers: false,
    jobs: [job({ name: 'tick', args: script(''), every: '1m' })],
    supervisorFactory: () => ({ start() { started.push(t); return { status: () => ({ pid: 1 }), completion: new Promise(() => {}) }; } }),
  });
  scheduler.start();
  t = 5 * 60_000 + 30_000;
  scheduler.tick();
  assert.deepEqual(started, [t]);
  assert.equal(scheduler.jobs()[0].nextAt, 6 * 60_000);
});

test('history keeps the last finished runs', async () => {
  const scheduler = createScheduler({ history: 2, jobs: [job({ name: 'quick', args: script('') })] });
  const ids = [];
  for (let n = 0; n < 4; n++) {
    const { id } = scheduler.run('quick');
    ids.push(id);
    await until(() => scheduler.get(id)?.state === 'succeeded', 'run');
  }
  assert.deepEqual(scheduler.runs('quick').map((r) => r.id), [ids[3], ids[2]]);
  assert.equal(scheduler.get(ids[0]), null);
});

test('backoff grows by its factor and stops at its cap', () => {
  const retry = { attempts: 6, backoffMs: 1000, factor: 3, maxBackoffMs: 20_000 };
  assert.deepEqual([2, 3, 4, 5].map((n) => backoffFor(retry, n)), [1000, 3000, 9000, 20_000]);
});
