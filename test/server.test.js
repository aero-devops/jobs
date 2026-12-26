import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { checkConfig } from '../src/config.js';
import { createScheduler } from '../src/scheduler.js';
import { createJobsServer } from '../src/server.js';

const CONTROL = { method: 'POST', headers: { 'X-Aero-Control': '1' } };

async function withServer(run) {
  const { jobs } = checkConfig({ jobs: [
    { name: 'hold', command: process.execPath, args: ['-e', 'console.log("holding"); setInterval(() => {}, 1000)'], every: '1h', grace: '2s' },
  ] });
  const scheduler = createScheduler({ jobs });
  scheduler.start();
  const server = createJobsServer(scheduler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await run(base, scheduler); } finally { await scheduler.stop(); server.close(); }
}

test('runs, inspects and cancels a job over HTTP', async () => {
  await withServer(async (base) => {
    const { jobs } = await (await fetch(`${base}/api/jobs`)).json();
    assert.equal(jobs[0].name, 'hold');
    assert.equal(jobs[0].schedule, 'every 1h');
    assert.equal(jobs[0].state, 'idle');

    assert.equal((await fetch(`${base}/api/jobs/hold/run`, { method: 'POST' })).status, 403);
    assert.equal((await fetch(`${base}/api/jobs/hold/run`, { method: 'POST', headers: { 'X-Aero-Control': '1', Origin: 'http://evil.example' } })).status, 403);
    const started = await fetch(`${base}/api/jobs/hold/run`, CONTROL);
    assert.equal(started.status, 202);
    const { run } = await started.json();
    assert.equal(run.state, 'running');
    assert.equal((await fetch(`${base}/api/jobs/hold/run`, CONTROL)).status, 409);
    assert.equal((await fetch(`${base}/api/jobs/other/run`, CONTROL)).status, 404);

    const { apps } = await (await fetch(`${base}/api/apps`)).json();
    assert.equal(apps[0].name, 'hold');
    assert.equal(apps[0].state, 'running');
    assert.ok(Number.isSafeInteger(apps[0].pid));

    await new Promise((resolve) => setTimeout(resolve, 300));
    const detail = (await (await fetch(`${base}/api/runs/${run.id}`)).json()).run;
    assert.equal(detail.attempts[0].pid, apps[0].pid);

    const cancelled = await fetch(`${base}/api/runs/${run.id}/cancel`, CONTROL);
    assert.equal(cancelled.status, 200);
    assert.equal((await cancelled.json()).run.state, 'cancelled');
    assert.equal((await fetch(`${base}/api/runs/${run.id}/cancel`, CONTROL)).status, 409);
    assert.equal((await fetch(`${base}/api/runs/999/cancel`, CONTROL)).status, 404);

    const done = (await (await fetch(`${base}/api/runs/${run.id}`)).json()).run;
    assert.deepEqual(done.attempts[0].lines.map((line) => line.text), ['holding']);
    const { runs } = await (await fetch(`${base}/api/jobs/hold/runs`)).json();
    assert.deepEqual(runs.map((r) => [r.id, r.state]), [[run.id, 'cancelled']]);
    assert.equal((await fetch(`${base}/api/jobs/other/runs`)).status, 404);
    assert.equal((await fetch(`${base}/api/runs/999`)).status, 404);

    const snapshot = await (await fetch(`${base}/api/snapshot`)).json();
    assert.deepEqual(snapshot.events.map((e) => e.type), ['started', 'cancelled']);
    assert.equal(snapshot.jobs[0].runs[0].id, run.id);
    assert.equal((await fetch(`${base}/api/jobs`, { method: 'DELETE' })).status, 405);
  });
});

test('serves the dashboard with its fonts and headers', async () => {
  await withServer(async (base) => {
    const page = await fetch(`${base}/`);
    assert.match(await page.text(), /<h1 id="page-title">Jobs<\/h1>/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    for (const path of ['/app.js', '/rings.js', '/style.css', '/fonts.css', '/favicon.png', '/fonts/PixelifySans.ttf', '/fonts/SpaceMono-Regular.ttf']) {
      assert.equal((await fetch(`${base}${path}`)).status, 200, path);
    }
  });
});

test('refuses requests that do not name the local host', async () => {
  await withServer(async (base) => {
    const { port } = new URL(base);
    const status = await new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '/api/jobs', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); })
        .on('error', reject).end();
    });
    assert.equal(status, 403);
  });
});
