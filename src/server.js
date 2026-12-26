import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ConflictError } from './scheduler.js';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/rings.js', ['rings.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/fonts.css', ['fonts.css', 'text/css; charset=utf-8']],
  ['/fonts/PixelifySans.ttf', ['fonts/PixelifySans.ttf', 'font/ttf']],
  ['/fonts/SpaceMono-Regular.ttf', ['fonts/SpaceMono-Regular.ttf', 'font/ttf']],
  ['/favicon.png', ['favicon.png', 'image/png']],
]);

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

/**
 * HTTP API and dashboard for a scheduler. Listen on loopback only.
 * POST requests need the X-Aero-Control: 1 header, as in Aero Core.
 */
export function createJobsServer(scheduler) {
  return createHttpServer(async (request, response) => {
    response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; connect-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    const host = request.headers.host ?? '';
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return json(response, 403, { error: 'Local host only' });
    let url;
    try { url = new URL(request.url, `http://${host}`); }
    catch { return json(response, 400, { error: 'Invalid URL' }); }
    const { pathname } = url;
    const read = request.method === 'GET' || request.method === 'HEAD';

    if (request.method === 'POST') {
      if (request.headers['x-aero-control'] !== '1' || (request.headers.origin && request.headers.origin !== `http://${host}`)) {
        return json(response, 403, { error: 'Control request denied' });
      }
      try {
        const run = /^\/api\/jobs\/([a-zA-Z0-9_-]{1,64})\/run$/.exec(pathname);
        if (run) return json(response, 202, { run: scheduler.run(run[1]) });
        const cancel = /^\/api\/runs\/(\d{1,15})\/cancel$/.exec(pathname);
        if (cancel) return json(response, 200, { run: await scheduler.cancel(cancel[1]) });
      } catch (error) {
        if (error instanceof RangeError) return json(response, 404, { error: error.message });
        if (error instanceof ConflictError) return json(response, 409, { error: error.message });
        return json(response, 500, { error: error.message });
      }
      return json(response, 404, { error: 'Not found' });
    }
    if (!read) return json(response, 405, { error: 'Method not allowed' });

    if (pathname === '/health') return json(response, 200, { status: 'ok' });
    if (pathname === '/api/snapshot') return json(response, 200, scheduler.snapshot());
    if (pathname === '/api/jobs') return json(response, 200, { jobs: scheduler.jobs() });
    // The read-only shape of Aero Core's GET /api/apps, so Aero Metrics can
    // measure the process of each running job with --core.
    if (pathname === '/api/apps') return json(response, 200, { apps: scheduler.processes() });
    const runs = /^\/api\/jobs\/([a-zA-Z0-9_-]{1,64})\/runs$/.exec(pathname);
    if (runs) {
      try { return json(response, 200, { runs: scheduler.runs(runs[1]) }); }
      catch { return json(response, 404, { error: 'Unknown job' }); }
    }
    const one = /^\/api\/runs\/(\d{1,15})$/.exec(pathname);
    if (one) {
      const run = scheduler.get(one[1]);
      return run ? json(response, 200, { run }) : json(response, 404, { error: 'Unknown run' });
    }
    if (STATIC.has(pathname)) {
      const [filename, contentType] = STATIC.get(pathname);
      try {
        const body = await readFile(join(PUBLIC_DIR, filename));
        response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        return response.end(body);
      } catch {
        return json(response, 500, { error: 'Static asset unavailable' });
      }
    }
    return json(response, 404, { error: 'Not found' });
  });
}
