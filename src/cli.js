#!/usr/bin/env node
import { readConfig } from './config.js';
import { describe, webhook } from './notify.js';
import { createScheduler } from './scheduler.js';
import { createJobsServer } from './server.js';

function argument(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

try {
  const configPath = argument('--config');
  if (!configPath) throw new Error('Pass --config path/to/jobs.json (see examples/jobs.json)');
  const config = await readConfig(configPath);
  const port = Number(argument('--port') ?? '4178');
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535');

  const send = config.notify.webhook ? webhook(config.notify.webhook, { on: config.notify.on }) : null;
  const scheduler = createScheduler({
    ...config,
    onEvent(event) {
      console.log(describe(event));
      if (send) send(event).catch((error) => console.error(`Webhook failed: ${error.message}`));
    },
  });
  const server = createJobsServer(scheduler);
  server.listen(port, '127.0.0.1', () => {
    console.log(`Aero Jobs has ${config.jobs.length} job(s) at http://127.0.0.1:${port}`);
    for (const job of scheduler.jobs()) console.log(`  ${job.name}  ${job.schedule}${job.retry.attempts > 1 ? `, up to ${job.retry.attempts} attempts` : ''}`);
  });
  scheduler.start();
  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    await scheduler.stop();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (error) {
  console.error(`Aero Jobs could not start: ${error.message}`);
  process.exitCode = 1;
}
