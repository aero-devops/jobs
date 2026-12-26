const PAST = { started: 'started', retrying: 'failed, will retry', succeeded: 'succeeded', failed: 'failed', cancelled: 'cancelled', queued: 'queued', skipped: 'skipped' };

/** One line per scheduler event, for the terminal. */
export function describe(event) {
  const time = new Date(event.at).toISOString();
  const attempt = event.attempt ? ` attempt ${event.attempt}` : '';
  const detail = [
    event.type === 'retrying' ? `retry in ${Math.round(event.delayMs / 100) / 10} s` : null,
    event.reason ?? null,
  ].filter(Boolean).join(', ');
  return `${time} ${event.job} run ${event.run}${attempt} ${PAST[event.type] ?? event.type}${detail ? `: ${detail}` : ''}`;
}

/**
 * Posts each finished run whose state is in `on` to a webhook as JSON:
 * { "at", "job", "run", "state", "attempts", "reason" }.
 */
export function webhook(url, { on = ['failed'], timeoutMs = 5000, fetchImpl = globalThis.fetch } = {}) {
  return async function post(event) {
    if (!on.includes(event.type)) return false;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'aero-jobs' },
      body: JSON.stringify({ at: event.at, job: event.job, run: event.run, state: event.type, attempts: event.attempts, reason: event.reason ?? null }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Webhook answered ${response.status}`);
    return true;
  };
}
