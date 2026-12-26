import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { checkConfig, readConfig } from '../src/config.js';

test('fills in defaults and resolves the working folder', () => {
  const { jobs, history, maxOutputLines, notify } = checkConfig({ jobs: [{ name: 'a', command: 'node', every: '5m', cwd: 'scripts' }] }, { base: '/srv/app' });
  assert.deepEqual(jobs[0], {
    name: 'a', command: 'node', args: [], cwd: resolve('/srv/app', 'scripts'), env: {}, every: '5m',
    timeoutMs: null, graceMs: 5000, retry: { attempts: 1, backoffMs: 1000, factor: 2, maxBackoffMs: 300_000 }, overlap: 'skip',
  });
  assert.equal(history, 50);
  assert.equal(maxOutputLines, 200);
  assert.deepEqual(notify, {});
  assert.deepEqual(checkConfig({ notify: { webhook: 'http://127.0.0.1:9000/hook' } }).notify, { webhook: 'http://127.0.0.1:9000/hook', on: ['failed'] });
});

test('reads the example configuration', async () => {
  const path = resolve(dirname(fileURLToPath(import.meta.url)), '../examples/jobs.json');
  const config = await readConfig(path);
  assert.deepEqual(config.jobs.map((job) => job.name), ['backup', 'sync', 'report', 'rebuild']);
  assert.equal(config.jobs[0].cwd, dirname(path));
  assert.equal(config.jobs[1].retry.attempts, 4);
  assert.equal(config.jobs[3].timeoutMs, 40_000);
});

test('rejects invalid jobs with a message that names them', () => {
  const cases = [
    [{ jobs: [{ name: 'bad name', command: 'x' }] }, /name/],
    [{ jobs: [{ name: 'a' }] }, /Job a needs a command/],
    [{ jobs: [{ name: 'a', command: 'x', args: 'one' }] }, /args/],
    [{ jobs: [{ name: 'a', command: 'x', every: '1s', cron: '* * * * *' }] }, /either every or cron/],
    [{ jobs: [{ name: 'a', command: 'x', cron: '* * *' }] }, /Job a: A cron expression has five fields/],
    [{ jobs: [{ name: 'a', command: 'x', retry: { attempts: 0 } }] }, /retry.attempts/],
    [{ jobs: [{ name: 'a', command: 'x', retry: { factor: 0.5 } }] }, /retry.factor/],
    [{ jobs: [{ name: 'a', command: 'x', timeout: 'never' }] }, /timeout/],
    [{ jobs: [{ name: 'a', command: 'x', overlap: 'parallel' }] }, /overlap/],
    [{ jobs: [{ name: 'a', command: 'x', env: { A: 1 } }] }, /env/],
    [{ jobs: [{ name: 'a', command: 'x' }, { name: 'a', command: 'y' }] }, /Duplicate job name: a/],
    [{ history: 0 }, /history/],
    [{ notify: { webhook: 'ftp://example' } }, /webhook/],
    [{ notify: { on: ['exploded'] } }, /notify.on/],
  ];
  for (const [document, message] of cases) assert.throws(() => checkConfig(document), message);
});
