import { band, paint } from './rings.js';

const jobsElement = document.querySelector('#jobs');
const message = document.querySelector('#message');
const eventsElement = document.querySelector('#events');
const jobCount = document.querySelector('#job-count');
const activeCount = document.querySelector('#active-count');
const serverTime = document.querySelector('#server-time');

const CELL = 4;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const panels = new Map();
let snapshot = null;
let receivedAt = 0;
let phase = 0;

const clock = () => (snapshot ? snapshot.at + (performance.now() - receivedAt) : Date.now());

function seconds(ms) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

/** How much time a band spans: about six scheduled runs, within 2 min and 6 h. */
const windowOf = (job) => (job.periodMs ? Math.min(6 * 3_600_000, Math.max(120_000, job.periodMs * 6)) : 600_000);

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `Request failed: ${response.status}`);
  return data;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function control(path, button) {
  message.textContent = '';
  button.disabled = true;
  try {
    await request(path, { method: 'POST', headers: { 'X-Aero-Control': '1' } });
    await refresh();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function panel(name) {
  if (panels.has(name)) return panels.get(name);
  const root = element('article', 'job');
  const head = element('div', 'job-head');
  const title = element('div');
  const heading = element('h3', '', name);
  const meta = element('div', 'meta');
  title.append(heading, meta);
  const state = element('span', 'tag off');
  head.append(title, state);
  const canvas = element('canvas', 'rings');
  canvas.setAttribute('aria-hidden', 'true');
  const axis = element('div', 'axis');
  const left = element('span', '', 'now'); const right = element('span');
  axis.append(left, right);
  const actions = element('div', 'actions');
  const runButton = element('button', '', 'Run now');
  runButton.type = 'button';
  const cancelButton = element('button', '', 'Cancel');
  cancelButton.type = 'button';
  actions.append(runButton, cancelButton);
  const runs = element('div', 'runs');
  runs.setAttribute('aria-label', `Recent runs of ${name}`);
  const output = element('pre');
  output.setAttribute('aria-label', `Output of the selected run of ${name}`);
  root.append(head, canvas, axis, actions, runs, output);
  const entry = { name, root, meta, state, canvas, right, runButton, cancelButton, runs, output, job: null, selected: null, shown: null };
  runButton.addEventListener('click', () => control(`/api/jobs/${encodeURIComponent(name)}/run`, runButton));
  cancelButton.addEventListener('click', () => {
    const id = entry.job?.active?.id ?? entry.job?.queued?.id;
    if (id) control(`/api/runs/${id}/cancel`, cancelButton);
  });
  panels.set(name, entry);
  return entry;
}

function draw(entry) {
  const { canvas, job } = entry;
  if (!job) return;
  const cols = Math.max(20, Math.floor(canvas.clientWidth / CELL));
  const rows = Math.max(12, Math.floor(canvas.clientHeight / CELL));
  if (canvas.width !== cols || canvas.height !== rows) { canvas.width = cols; canvas.height = rows; }
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(cols, rows);
  ctx.putImageData(paint(band(cols, rows, { runs: job.runs, now: clock(), windowMs: windowOf(job), phase }), cols, rows, image), 0, 0);
}

// About eight frames a second: error-diffused grain shimmers if it is
// recomputed every frame, and smoke does not need sixty to move.
let frame = 0;
function animate() {
  if (frame++ % 7 === 0) {
    if (!still.matches) phase += 0.5;
    for (const entry of panels.values()) if (entry.root.isConnected) draw(entry);
  }
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

function stateTag(job, now) {
  if (job.state === 'running') return [`running, attempt ${job.active.attempts.length} of ${job.retry.attempts}`, true];
  if (job.state === 'retrying') return [`retry in ${seconds(job.active.nextAttemptAt - now)}`, false];
  if (job.state === 'queued') return ['queued', false];
  return [job.last ? job.last.state : 'idle', false];
}

function describeJob(job, now) {
  const parts = [job.schedule];
  if (job.nextAt) parts.push(`next in ${seconds(job.nextAt - now)}`);
  if (job.retry.attempts > 1) parts.push(`up to ${job.retry.attempts} attempts`);
  if (job.timeoutMs) parts.push(`timeout ${seconds(job.timeoutMs)}`);
  if (job.skipped) parts.push(`${job.skipped} skipped`);
  return parts.join(' · ');
}

function runRow(entry, run) {
  const row = element('button', 'run');
  row.type = 'button';
  row.setAttribute('aria-pressed', String(entry.selected === run.id));
  const first = run.attempts[0]?.startedAt ?? run.createdAt;
  const took = run.endedAt && first ? seconds(run.endedAt - first) : run.state === 'running' ? 'running' : '';
  row.append(
    element('span', 'id', `#${run.id}`),
    element('span', 'trigger', run.trigger),
    element('span', 'state', run.state),
    element('span', 'tries', `${run.attempts.length} attempt${run.attempts.length === 1 ? '' : 's'}${run.reason && run.state !== 'succeeded' ? ` · ${run.reason}` : ''}`),
    element('span', 'took', took),
    element('span', 'when', new Date(first).toLocaleTimeString()),
  );
  row.addEventListener('click', () => { entry.selected = entry.selected === run.id ? null : run.id; render(); });
  return row;
}

async function showOutput(entry) {
  const id = entry.selected ?? entry.job.runs[0]?.id ?? null;
  if (id === null) { entry.output.textContent = 'Output will appear here when the job runs.'; return; }
  const run = entry.job.runs.find((r) => r.id === id);
  // A finished run's output does not change; fetch it once.
  const key = `${id}:${run?.state}:${run?.attempts.length}`;
  if (entry.shown === key && !['running', 'retrying'].includes(run?.state)) return;
  try {
    const { run: detail } = await request(`/api/runs/${id}`);
    entry.shown = key;
    const lines = detail.attempts.flatMap((attempt) => [
      `attempt ${attempt.n}${attempt.state === 'running' ? ', running' : `, ${attempt.state}${attempt.exitCode !== null ? ` (exit ${attempt.exitCode})` : ''}${attempt.timedOut ? ' (timed out)' : ''}`}`,
      ...attempt.lines.map((line) => `  ${line.stream === 'stderr' ? '!' : ' '} ${line.text}`),
    ]);
    entry.output.textContent = `Run #${detail.id}, ${detail.trigger}\n${lines.join('\n')}`;
  } catch (error) {
    entry.output.textContent = error.message;
  }
}

function render() {
  const now = clock();
  const shown = snapshot.jobs.map((job) => {
    const entry = panel(job.name);
    entry.job = job;
    entry.meta.textContent = describeJob(job, now);
    const [text, on] = stateTag(job, now);
    entry.state.textContent = text;
    entry.state.className = `tag ${on ? 'on' : 'off'}`;
    entry.right.textContent = `${seconds(windowOf(job))} ago`;
    entry.runButton.disabled = Boolean(job.active) && (job.overlap !== 'queue' || Boolean(job.queued));
    entry.cancelButton.disabled = !job.active && !job.queued;
    if (entry.selected !== null && !job.runs.some((run) => run.id === entry.selected)) entry.selected = null;
    entry.runs.replaceChildren(...job.runs.slice(0, 8).map((run) => runRow(entry, run)));
    showOutput(entry);
    return entry.root;
  });
  if (!shown.length) shown.push(element('div', 'empty', 'No jobs are configured.'));
  jobsElement.replaceChildren(...shown);

  eventsElement.textContent = snapshot.events.length
    ? [...snapshot.events].reverse().slice(0, 40).map((event) => {
      const time = new Date(event.at).toLocaleTimeString();
      const attempt = event.attempt ? ` attempt ${event.attempt}` : '';
      const why = event.type === 'retrying' ? `, retry in ${seconds(event.delayMs)}` : '';
      return `${time}  ${event.job} #${event.run}${attempt}  ${event.type}${why}${event.reason && event.type !== 'retrying' ? `  ${event.reason}` : ''}`;
    }).join('\n')
    : 'Runs will be listed here as they start and end.';
  const active = snapshot.jobs.filter((job) => job.state === 'running').length;
  jobCount.textContent = `${snapshot.jobs.length} job${snapshot.jobs.length === 1 ? '' : 's'}`;
  activeCount.textContent = `${active} running`;
  serverTime.textContent = `Updated ${new Date(snapshot.at).toLocaleTimeString()}`;
}

async function refresh() {
  try {
    snapshot = await request('/api/snapshot');
    receivedAt = performance.now();
    message.textContent = '';
    render();
  } catch (error) {
    message.textContent = error.message;
  }
}

refresh();
setInterval(refresh, 1000);
