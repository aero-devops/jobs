import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createSchedule, parseDuration } from './schedule.js';

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const OVERLAP = ['skip', 'queue'];
export const NOTIFY_STATES = ['succeeded', 'failed', 'cancelled'];

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value;
}

function bounded(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} must be a whole number between ${min} and ${max}`);
  return value;
}

function duration(value, label, min, max) {
  const ms = parseDuration(value, label);
  if (ms < min || ms > max) throw new Error(`${label} must be between ${min} ms and ${max} ms`);
  return ms;
}

function httpUrl(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} must be an http URL`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${label} must be an http URL`);
  return url.href;
}

/** Validates one job. `cwd` is resolved against `base`, which is also the default. */
export function checkJob(job, { base = process.cwd() } = {}) {
  object(job, 'Each job');
  if (typeof job.name !== 'string' || !NAME.test(job.name)) throw new Error('Each job needs a name of 1-64 letters, numbers, underscores or hyphens');
  const label = `Job ${job.name}`;
  if (typeof job.command !== 'string' || !job.command.trim() || job.command.includes('\0')) throw new Error(`${label} needs a command`);
  const args = job.args ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) throw new Error(`${label}: args must be an array of strings`);
  if (job.cwd !== undefined && (typeof job.cwd !== 'string' || !job.cwd.trim())) throw new Error(`${label}: cwd must be a path`);
  const env = {};
  if (job.env !== undefined) {
    for (const [key, value] of Object.entries(object(job.env, `${label}: env`))) {
      if (!key || key.includes('=') || key.includes('\0') || typeof value !== 'string' || value.includes('\0')) throw new Error(`${label}: env must map names to strings`);
      env[key] = value;
    }
  }
  try { createSchedule({ every: job.every, cron: job.cron }); }
  catch (error) { throw new Error(`${label}: ${error.message}`); }

  const retry = { attempts: 1, backoffMs: 1000, factor: 2, maxBackoffMs: 300_000 };
  if (job.retry !== undefined) {
    object(job.retry, `${label}: retry`);
    if (job.retry.attempts !== undefined) retry.attempts = bounded(job.retry.attempts, `${label}: retry.attempts`, 1, 100);
    if (job.retry.backoff !== undefined) retry.backoffMs = duration(job.retry.backoff, `${label}: retry.backoff`, 0, 86_400_000);
    if (job.retry.factor !== undefined) {
      if (typeof job.retry.factor !== 'number' || !(job.retry.factor >= 1 && job.retry.factor <= 10)) throw new Error(`${label}: retry.factor must be between 1 and 10`);
      retry.factor = job.retry.factor;
    }
    if (job.retry.maxBackoff !== undefined) retry.maxBackoffMs = duration(job.retry.maxBackoff, `${label}: retry.maxBackoff`, 0, 86_400_000);
  }
  const timeoutMs = job.timeout === undefined ? null : duration(job.timeout, `${label}: timeout`, 1, 86_400_000);
  const graceMs = job.grace === undefined ? 5000 : duration(job.grace, `${label}: grace`, 0, 60_000);
  const overlap = job.overlap ?? 'skip';
  if (!OVERLAP.includes(overlap)) throw new Error(`${label}: overlap must be "skip" or "queue"`);

  return {
    name: job.name,
    command: job.command,
    args: [...args],
    cwd: resolve(base, job.cwd ?? '.'),
    env,
    ...(job.every !== undefined ? { every: job.every } : {}),
    ...(job.cron !== undefined ? { cron: job.cron } : {}),
    timeoutMs,
    graceMs,
    retry,
    overlap,
  };
}

/** Validates a configuration object; paths are resolved against `base`. */
export function checkConfig(document = {}, { base = process.cwd() } = {}) {
  object(document, 'Config');
  if (!Array.isArray(document.jobs ?? [])) throw new Error('jobs must be an array');
  const jobs = (document.jobs ?? []).map((job) => checkJob(job, { base }));
  const names = new Set();
  for (const job of jobs) {
    if (names.has(job.name)) throw new Error(`Duplicate job name: ${job.name}`);
    names.add(job.name);
  }
  const history = document.history === undefined ? 50 : bounded(document.history, 'history', 1, 1000);
  const maxOutputLines = document.maxOutputLines === undefined ? 200 : bounded(document.maxOutputLines, 'maxOutputLines', 1, 10_000);
  let notify = {};
  if (document.notify !== undefined) {
    object(document.notify, 'notify');
    if (document.notify.webhook !== undefined) notify.webhook = httpUrl(document.notify.webhook, 'notify.webhook');
    const on = document.notify.on ?? ['failed'];
    if (!Array.isArray(on) || !on.length || on.some((state) => !NOTIFY_STATES.includes(state))) throw new Error(`notify.on must list some of ${NOTIFY_STATES.join(', ')}`);
    notify.on = [...new Set(on)];
  }
  return { jobs, history, maxOutputLines, notify };
}

export async function readConfig(filePath) {
  const absolutePath = resolve(filePath);
  let document;
  try { document = JSON.parse(await readFile(absolutePath, 'utf8')); }
  catch (error) { throw new Error(`Could not read ${absolutePath}: ${error.message}`); }
  return { ...checkConfig(document, { base: dirname(absolutePath) }), filePath: absolutePath };
}
