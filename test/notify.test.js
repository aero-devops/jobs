import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, webhook } from '../src/notify.js';

test('describes events in one line', () => {
  assert.equal(describe({ at: 0, type: 'retrying', job: 'sync', run: 3, attempt: 1, delayMs: 2000, reason: 'Exited with code 1' }), '1970-01-01T00:00:00.000Z sync run 3 attempt 1 failed, will retry: retry in 2 s, Exited with code 1');
  assert.equal(describe({ at: 0, type: 'succeeded', job: 'sync', run: 3, attempts: 3 }), '1970-01-01T00:00:00.000Z sync run 3 succeeded');
});

test('posts only the finished runs it is asked for', async () => {
  const posted = [];
  const send = webhook('http://127.0.0.1:9/hook', { on: ['failed', 'cancelled'], fetchImpl: async (url, init) => { posted.push([url, JSON.parse(init.body)]); return { ok: true }; } });
  assert.equal(await send({ at: 5, type: 'succeeded', job: 'a', run: 1, attempts: 1 }), false);
  assert.equal(await send({ at: 6, type: 'failed', job: 'a', run: 2, attempts: 3, reason: 'Exited with code 1' }), true);
  assert.deepEqual(posted, [['http://127.0.0.1:9/hook', { at: 6, job: 'a', run: 2, state: 'failed', attempts: 3, reason: 'Exited with code 1' }]]);
  const failing = webhook('http://127.0.0.1:9/hook', { fetchImpl: async () => ({ ok: false, status: 500 }) });
  await assert.rejects(failing({ type: 'failed' }), /Webhook answered 500/);
});
