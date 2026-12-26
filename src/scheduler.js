import { createSupervisor } from 'aero-shell-runtime';
import { createSchedule, formatDuration } from './schedule.js';

const MAX_TIMER_MS = 60_000;
const ACTIVE = new Set(['queued', 'running', 'retrying']);

/** Thrown for a request that conflicts with a job's or run's state. */
export class ConflictError extends Error {}

/** Delay before attempt `n` (2, 3, ...): backoff, multiplied by factor each time, capped. */
export function backoffFor(retry, n) {
  return Math.min(retry.maxBackoffMs, Math.round(retry.backoffMs * retry.factor ** Math.max(0, n - 2)));
}

/**
 * Runs jobs on their schedules and on request, through Aero Shell.
 *
 * A run is one execution of a job. It makes up to `retry.attempts` attempts:
 * an attempt that exits non-zero, times out or cannot start is retried after
 * a growing backoff. A cancelled run stops its process and is never retried.
 *
 * Run states:   queued -> running <-> retrying -> succeeded | failed | cancelled
 * Attempt states:        running -> succeeded | failed | cancelled
 *
 * Every attempt gets its own Shell supervisor, so its output is kept with
 * the run and nothing grows without bound. Each job keeps its last `history`
 * finished runs in memory.
 */
export function createScheduler({
  jobs = [],
  history = 50,
  maxOutputLines = 200,
  onEvent = () => {},
  now = Date.now,
  timers = true,
  supervisorFactory = () => createSupervisor({ maxOutputLines }),
  eventLimit = 100,
} = {}) {
  const table = new Map();
  const runs = new Map();
  const events = [];
  let sequence = 0;
  let wakeTimer = null;
  let started = false;
  let stopped = false;

  for (const config of jobs) {
    if (table.has(config.name)) throw new Error(`Duplicate job name: ${config.name}`);
    table.set(config.name, {
      config,
      schedule: createSchedule({ every: config.every, cron: config.cron }),
      nextAt: null,
      runs: [],
      active: null,
      queued: null,
      skipped: 0,
      lastSkippedAt: null,
    });
  }

  function emit(type, run, extra = {}) {
    const event = { at: now(), type, job: run.job, run: run.id, ...extra };
    events.push(event);
    if (events.length > eventLimit) events.splice(0, events.length - eventLimit);
    try { onEvent(event, run); } catch { /* a listener must not stop the scheduler */ }
  }

  function job(name) {
    const entry = table.get(name);
    if (!entry) throw new RangeError(`Unknown job: ${name}`);
    return entry;
  }

  function attemptSummary(attempt, lines = false, live = null) {
    const { n, state, startedAt, endedAt, pid, exitCode, signal, timedOut, error } = attempt;
    // A running attempt's output is still with its supervisor.
    if (!lines) return { n, state, startedAt, endedAt, pid, exitCode, signal, timedOut, error };
    const output = live?.record === attempt ? live.supervisor.logs('attempt') ?? [] : attempt.lines;
    return { n, state, startedAt, endedAt, pid, exitCode, signal, timedOut, error, lines: output.map((line) => ({ ...line })) };
  }

  function runSummary(run, lines = false) {
    if (!run) return null;
    const { id, job: name, trigger, state, createdAt, startedAt, endedAt, nextAttemptAt, reason } = run;
    return { id, job: name, trigger, state, createdAt, startedAt, endedAt, nextAttemptAt, reason, maxAttempts: table.get(name).config.retry.attempts, attempts: run.attempts.map((attempt) => attemptSummary(attempt, lines, run.current)) };
  }

  function remember(entry, run) {
    entry.runs.push(run);
    runs.set(run.id, run);
    // Forget the oldest finished runs past the history limit.
    let finished = entry.runs.filter((r) => !ACTIVE.has(r.state)).length;
    while (finished > history) {
      const index = entry.runs.findIndex((r) => !ACTIVE.has(r.state));
      runs.delete(entry.runs[index].id);
      entry.runs.splice(index, 1);
      finished--;
    }
  }

  function createRun(entry, trigger) {
    const run = {
      id: ++sequence, job: entry.config.name, trigger, state: 'queued', createdAt: now(), startedAt: null, endedAt: null,
      nextAttemptAt: null, reason: null, attempts: [], cancelRequested: false, retryTimer: null, current: null,
    };
    run.done = new Promise((resolve) => { run.finish = resolve; });
    entry.runs.push(run);
    runs.set(run.id, run);
    return run;
  }

  function end(run, state, reason = null) {
    const entry = table.get(run.job);
    run.state = state;
    run.reason = reason;
    run.endedAt = now();
    run.nextAttemptAt = null;
    clearTimeout(run.retryTimer);
    run.retryTimer = null;
    if (entry.active === run) entry.active = null;
    if (entry.queued === run) entry.queued = null;
    entry.runs.splice(entry.runs.indexOf(run), 1);
    remember(entry, run);
    emit(state, run, { attempts: run.attempts.length, ...(reason ? { reason } : {}) });
    run.finish(runSummary(run));
    if (!entry.active && entry.queued && !stopped) begin(entry.queued);
  }

  function begin(run) {
    const entry = table.get(run.job);
    if (entry.queued === run) entry.queued = null;
    entry.active = run;
    run.state = 'running';
    run.startedAt = now();
    attempt(run);
  }

  function attempt(run) {
    const { config } = table.get(run.job);
    const record = {
      n: run.attempts.length + 1, state: 'running', startedAt: now(), endedAt: null, pid: null,
      exitCode: null, signal: null, timedOut: false, error: null, lines: [],
    };
    run.attempts.push(record);
    run.state = 'running';
    run.nextAttemptAt = null;
    const supervisor = supervisorFactory();
    run.current = { supervisor, record, timeout: null };
    let handle;
    try {
      handle = supervisor.start('attempt', {
        command: config.command,
        args: config.args,
        ...(config.cwd ? { cwd: config.cwd } : {}),
        env: { ...config.env, AERO_JOB: run.job, AERO_RUN: String(run.id), AERO_ATTEMPT: String(record.n), AERO_TRIGGER: run.trigger },
      });
    } catch (error) {
      record.error = error.message;
      settle(run, record, null);
      return;
    }
    record.pid = handle.status().pid;
    emit('started', run, { attempt: record.n, pid: record.pid });
    if (config.timeoutMs) {
      run.current.timeout = setTimeout(() => {
        record.timedOut = true;
        supervisor.stop('attempt', { graceMs: config.graceMs }).catch(() => {});
      }, config.timeoutMs);
    }
    handle.completion.then((status) => settle(run, record, status, supervisor));
  }

  function settle(run, record, status, supervisor) {
    clearTimeout(run.current?.timeout);
    run.current = null;
    record.endedAt = now();
    if (status) {
      record.exitCode = status.exitCode;
      record.signal = status.signal;
      record.error = record.error ?? status.error;
      record.lines = supervisor.logs('attempt') ?? [];
    }
    const { config } = table.get(run.job);
    if (run.cancelRequested) {
      record.state = 'cancelled';
      return end(run, 'cancelled', run.cancelReason ?? 'Cancelled');
    }
    const ok = !record.error && !record.timedOut && record.exitCode === 0;
    record.state = ok ? 'succeeded' : 'failed';
    if (ok) return end(run, 'succeeded');
    const why = record.error ?? (record.timedOut ? `Timed out after ${formatDuration(config.timeoutMs)}` : record.exitCode !== null ? `Exited with code ${record.exitCode}` : `Ended by ${record.signal}`);
    if (record.n < config.retry.attempts && !stopped) {
      const delay = backoffFor(config.retry, record.n + 1);
      run.state = 'retrying';
      run.nextAttemptAt = now() + delay;
      emit('retrying', run, { attempt: record.n, reason: why, delayMs: delay });
      run.retryTimer = setTimeout(() => { run.retryTimer = null; attempt(run); }, delay);
      return undefined;
    }
    return end(run, 'failed', why);
  }

  /** Starts or queues a run of `name`. Returns the run, or null if a scheduled run was skipped. */
  function trigger(name, kind = 'manual') {
    if (stopped) throw new ConflictError('Jobs is stopping');
    const entry = job(name);
    if (entry.active) {
      if (entry.config.overlap === 'queue' && !entry.queued) {
        const run = createRun(entry, kind);
        entry.queued = run;
        emit('queued', run);
        return runSummary(run);
      }
      if (kind === 'manual') throw new ConflictError(entry.queued ? `${name} already has a run waiting` : `${name} is already running`);
      entry.skipped++;
      entry.lastSkippedAt = now();
      emit('skipped', { job: name, id: entry.active.id }, { reason: 'Previous run still active' });
      return null;
    }
    const run = createRun(entry, kind);
    begin(run);
    return runSummary(run);
  }

  /** Cancels a queued, running or retrying run. Resolves once its process has exited. */
  async function cancel(id, reason = 'Cancelled') {
    const run = runs.get(Number(id));
    if (!run) throw new RangeError(`Unknown run: ${id}`);
    if (!ACTIVE.has(run.state)) throw new ConflictError(`Run ${run.id} has already ${run.state}`);
    if (run.cancelRequested) return run.done;
    run.cancelRequested = true;
    run.cancelReason = reason;
    if (run.state === 'queued' || run.state === 'retrying') {
      end(run, 'cancelled', reason);
      return run.done;
    }
    const { config } = table.get(run.job);
    clearTimeout(run.current?.timeout);
    await run.current?.supervisor.stop('attempt', { graceMs: config.graceMs }).catch(() => {});
    return run.done;
  }

  /** Typical time between scheduled runs, for drawing; null for manual jobs. */
  function period(entry) {
    if (entry.schedule.kind === 'every') return entry.schedule.intervalMs;
    if (entry.schedule.kind !== 'cron') return null;
    const first = entry.schedule.next(now());
    const second = first === null ? null : entry.schedule.next(first);
    return second === null ? null : second - first;
  }

  function wake() {
    wakeTimer = null;
    if (stopped) return;
    tick();
    arm();
  }

  function arm() {
    if (!timers || stopped) return;
    clearTimeout(wakeTimer);
    const soonest = Math.min(...[...table.values()].map((entry) => entry.nextAt ?? Infinity));
    if (soonest === Infinity) return;
    wakeTimer = setTimeout(wake, Math.min(MAX_TIMER_MS, Math.max(0, soonest - now())));
  }

  /**
   * Starts every job that is due. A scheduler that wakes late (after sleep,
   * say) runs each overdue job once, not once per missed slot.
   */
  function tick() {
    const at = now();
    for (const entry of table.values()) {
      if (entry.nextAt === null || entry.nextAt > at) continue;
      entry.nextAt = entry.schedule.next(at);
      trigger(entry.config.name, 'schedule');
    }
  }

  return {
    ConflictError,
    start() {
      if (started) return;
      started = true;
      const origin = now();
      for (const entry of table.values()) {
        entry.schedule = createSchedule({ every: entry.config.every, cron: entry.config.cron }, origin);
        entry.nextAt = entry.schedule.next(origin);
      }
      arm();
    },
    tick,
    trigger,
    run: (name) => trigger(name, 'manual'),
    cancel,
    /** Stops scheduling and cancels every active run. */
    async stop() {
      stopped = true;
      clearTimeout(wakeTimer);
      wakeTimer = null;
      const active = [...runs.values()].filter((run) => ACTIVE.has(run.state));
      await Promise.all(active.map((run) => cancel(run.id, 'Jobs stopped').catch(() => {})));
    },
    jobs() {
      return [...table.values()].map((entry) => ({
        name: entry.config.name,
        schedule: entry.schedule.text,
        kind: entry.schedule.kind,
        nextAt: entry.nextAt,
        periodMs: period(entry),
        overlap: entry.config.overlap,
        timeoutMs: entry.config.timeoutMs,
        retry: { ...entry.config.retry },
        state: entry.active?.state ?? (entry.queued ? 'queued' : 'idle'),
        active: runSummary(entry.active),
        queued: runSummary(entry.queued),
        last: runSummary([...entry.runs].reverse().find((run) => !ACTIVE.has(run.state))),
        skipped: entry.skipped,
        lastSkippedAt: entry.lastSkippedAt,
      }));
    },
    /** Runs of one job, newest first. */
    runs(name, { limit = history } = {}) {
      return [...job(name).runs].reverse().slice(0, limit).map((run) => runSummary(run));
    },
    /** One run with every attempt's output. */
    get(id) {
      const run = runs.get(Number(id));
      return run ? runSummary(run, true) : null;
    },
    /** The process of each job's current attempt, in the shape Aero Core's GET /api/apps uses. */
    processes() {
      return [...table.values()].map((entry) => {
        const pid = entry.active?.current?.record.pid ?? null;
        return { name: entry.config.name, state: pid ? 'running' : entry.active ? entry.active.state : 'idle', pid };
      });
    },
    events: () => events.map((event) => ({ ...event })),
    snapshot() {
      return { at: now(), jobs: this.jobs().map((entry) => ({ ...entry, runs: this.runs(entry.name, { limit: 20 }) })), events: this.events() };
    },
  };
}
