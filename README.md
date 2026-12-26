# Aero Jobs

![Plate 8, Rings: the word Jobs fires rings of smoke to the right, one per scheduled run; one ring has broken up into puffs, and a smaller ring close behind it is its retry](docs/banner.png)

Aero Jobs runs commands on a schedule or on request, on the machine where it runs. A failed attempt is retried after a growing backoff, an attempt that runs too long is stopped, and any run can be cancelled. A browser dashboard and a local HTTP API show each job, its recent runs and their output. Processes are started through [Aero Shell](https://github.com/aero-devops/shell), with no shell interpolation.

![The Jobs dashboard: recent events, then a band for each job where every attempt is a ring of smoke, with its runs and output below](docs/dashboard.png)

Each job in the dashboard is a band of air. Every attempt is a ring fired from the left: while it runs the ring is still forming at the nozzle, the only white in the band. When it ends it drifts right as it ages, larger for a longer attempt. A ring that succeeded keeps its shape; a failed one breaks up into puffs and the next ring is its retry; a cancelled one collapses into a thin smear.

## Run the demo

Requires Node.js 20 or later. Clone [jobs](https://github.com/aero-devops/jobs) and [shell](https://github.com/aero-devops/shell) beside each other, then:

```sh
cd jobs
npm install
npm run demo
```

Open the URL printed in the terminal (port 4178). The demo has four jobs that run `examples/work.mjs`:

| Job | Schedule | Shows |
| --- | --- | --- |
| `backup` | every 20 s | A 4 second run that succeeds |
| `sync` | every 30 s | Fails twice, then succeeds on its third attempt, 2 s and 4 s apart |
| `report` | cron `* * * * *` | A short run at the start of every minute |
| `rebuild` | manual | A 90 second run with a 40 second timeout: press Run now, then Cancel, or let it time out |

Every event is also printed in the terminal.

## Configure jobs

Copy `examples/jobs.json` and run `node src/cli.js --config path/to/jobs.json`.

```json
{
  "jobs": [
    {
      "name": "nightly-backup",
      "command": "node",
      "args": ["scripts/backup.mjs"],
      "cwd": "..",
      "cron": "30 2 * * *",
      "timeout": "20m",
      "retry": { "attempts": 3, "backoff": "1m", "factor": 2, "maxBackoff": "10m" }
    }
  ],
  "history": 50,
  "notify": { "webhook": "http://127.0.0.1:9000/hooks/jobs", "on": ["failed"] }
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `name` | required | 1 to 64 letters, numbers, `_` or `-` |
| `command`, `args` | required, `[]` | The executable and its arguments. They are passed as they are; nothing is run through a shell |
| `cwd` | the config file's folder | Working folder, relative to the config file |
| `env` | `{}` | Extra environment variables |
| `every` | | Run every interval, such as `"30s"`, `"5m"` or `"1h"`, counted from when Jobs started |
| `cron` | | Run on a five-field cron schedule in local time (below) |
| `timeout` | none | Stop an attempt that runs longer, and count it as failed |
| `grace` | `"5s"` | After asking a process to stop, how long to wait before killing it |
| `retry.attempts` | `1` | Attempts per run, the first included |
| `retry.backoff`, `factor`, `maxBackoff` | `"1s"`, `2`, `"5m"` | Wait before the second attempt, how much each later wait grows, and the longest wait |
| `overlap` | `"skip"` | When a run is due while the last is still active: `skip` it, or `queue` one to start next |

A job with neither `every` nor `cron` runs only on request. Durations are milliseconds or a number with `ms`, `s`, `m`, `h` or `d`.

Cron expressions have five fields, `minute hour day-of-month month day-of-week`, each taking `*`, numbers, ranges `1-5`, lists `1,15` and steps `*/10`. Months and days take names such as `jan` and `mon`; 0 and 7 are both Sunday. `@hourly`, `@daily`, `@weekly`, `@monthly` and `@yearly` are shorthands. As in Vixie cron, when both day fields are set, a day matching either one runs. When the clocks change, a time that is skipped does not run that day, and a time that happens twice runs once.

Each attempt's process gets `AERO_JOB`, `AERO_RUN`, `AERO_ATTEMPT` and `AERO_TRIGGER` (`schedule` or `manual`) in its environment, so a script can tell a retry from a first try.

## Runs, retries and cancellation

A run is one execution of a job, made of one or more attempts:

```
queued -> running <-> retrying -> succeeded | failed | cancelled
```

An attempt fails when it exits with a code other than 0, is ended by a signal, cannot start, or passes its timeout. If attempts remain, the run waits for its backoff and tries again; otherwise it fails with the last attempt's reason. Cancelling a running run asks its process to stop, kills it after `grace`, and never retries. Cancelling a run that is queued or waiting to retry ends it at once. When Jobs exits it cancels every active run.

If the machine sleeps through a scheduled time, Jobs runs that job once when it wakes, not once for every slot it missed.

If `notify.webhook` is set, every finished run whose state is listed in `notify.on` (default `["failed"]`) is posted as JSON: `{ "at", "job", "run", "state", "attempts", "reason" }`.

## HTTP API

| Method | Path | Result |
| --- | --- | --- |
| GET | `/health` | Server health |
| GET | `/api/jobs` | Every job with its schedule, next run, active run and last finished run |
| GET | `/api/jobs/:name/runs` | Recent runs of one job, newest first |
| GET | `/api/runs/:id` | One run, with every attempt and its output |
| GET | `/api/snapshot` | Everything the dashboard draws, in one answer |
| GET | `/api/apps` | The process of each job's current attempt, in Aero Core's `/api/apps` shape |
| POST | `/api/jobs/:name/run` | Start a run now (409 if one is active and `overlap` is `skip`) |
| POST | `/api/runs/:id/cancel` | Cancel a run; answers once its process has exited |

POST requests require the `X-Aero-Control: 1` header, as in Core. The header is a browser request guard, not user authentication. The server listens on `127.0.0.1`, refuses requests for any other host name, has no user authentication, and must not be exposed to the network. The configuration file is trusted local input: it can run any executable available to the Jobs process.

## Measure jobs with Metrics

Because Jobs answers `GET /api/apps` the way Core does, [Aero Metrics](https://github.com/aero-devops/metrics) can measure the CPU and memory of each job while it runs:

```sh
node ../metrics/src/cli.js --core http://127.0.0.1:4178
```

## Use it from code

```js
import { checkConfig, createScheduler } from 'aero-jobs';

const { jobs } = checkConfig({ jobs: [{ name: 'tidy', command: 'node', args: ['tidy.mjs'], every: '10m', retry: { attempts: 3 } }] });
const scheduler = createScheduler({ jobs, onEvent: (event) => console.log(event.type, event.job) });
scheduler.start();
const run = scheduler.run('tidy');
await scheduler.cancel(run.id);
await scheduler.stop();
```

## Limits

Jobs runs on one machine, and only while it is running. Schedules and run history live in memory: a restart forgets past runs and does not catch up on runs it missed while stopped. Cancelling or timing out an attempt stops the process Jobs started, not processes that one started in turn. Jobs does not yet run work on remote hosts, depend one job on another, or limit how many jobs run at once.

## Development

`npm test` runs the cron, configuration, scheduler and API checks. The scheduler tests start real processes to check retries, timeouts and cancellation. The Shell package has its own tests.
