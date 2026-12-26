// Plate 8, Rings, drawn live. Each job is a nozzle at the left edge of its
// band, and every attempt is a ring of smoke it fires. While an attempt runs
// its ring is still forming at the nozzle, fed by a jet, and only it reaches
// chalk. When the attempt ends the ring leaves the nozzle and drifts right
// as it ages; a longer attempt made a larger ring. A ring that succeeded
// keeps its shape in ash. A failed one has broken up into scattered puffs,
// and its retry is the next ring, fired after the backoff. A cancelled ring
// was cut off: it collapses into a thin graphite smear and is gone soonest.
// While a retry waits, pressure builds at the nozzle. All air thins out
// before the band's edges.

export const INKS = [[8, 8, 8], [58, 58, 55], [142, 142, 136], [245, 245, 240]];
const LEVELS = [0, 0.3, 0.6, 1];

export const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
export const hash = (n) => {
  let h = (Math.round(n * 7919) * 0x27d4eb2d + 0x165667b1) | 0;
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16; h = Math.imul(h, 0x27d4eb2d);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
};

/** Ring radius for an attempt that ran `ms`, as a share of the band height. */
export const sizeOf = (ms) => 0.17 + 0.13 * smooth(0, 1, Math.log10(1 + Math.max(0, ms) / 1000) / 2.2);

function blob(values, cols, rows, cx, cy, sx, sy, tone) {
  const x0 = Math.max(0, Math.floor(cx - sx * 3)); const x1 = Math.min(cols - 1, Math.ceil(cx + sx * 3));
  const y0 = Math.max(0, Math.floor(cy - sy * 3)); const y1 = Math.min(rows - 1, Math.ceil(cy + sy * 3));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = (x - cx) / sx; const dy = (y - cy) / sy;
    const i = y * cols + x;
    values[i] = Math.max(values[i], tone * Math.exp(-(dx * dx + dy * dy) / 2));
  }
}

/**
 * Adds one ring. `x` is the ring's centre in cells, `r` the distance from
 * the centre to each core, `age` 0..1 how far it has travelled, `state` one
 * of running, succeeded, failed, cancelled, and `seed` keeps its grain put.
 */
export function ring(values, cols, rows, { x, r, age = 0, state, seed = 0, pulse = 0 }) {
  const mid = (rows - 1) / 2;
  const rc = Math.max(1.4, r * 0.36);
  if (state === 'cancelled') {
    // cut off: the cores have collapsed toward the axis and smeared flat
    const life = 1 - smooth(0.05, 0.55, age);
    if (life <= 0) return;
    for (const side of [-1, 1]) blob(values, cols, rows, x, mid + side * r * 0.35, rc * 3.2, rc * 0.55, 0.42 * life);
    return;
  }
  if (state === 'failed') {
    // broken up: the ring's smoke scattered into puffs that keep spreading
    const life = 1 - smooth(0.3, 0.9, age);
    const spread = r * (0.35 + 1.4 * Math.sqrt(age));
    for (let n = 0; n < 14; n++) {
      const side = n % 2 ? 1 : -1;
      const px = x + (hash(seed * 31 + n) - 0.35) * spread * 2;
      const py = mid + side * r * 1.1 + (hash(seed * 31 + n + 100) - 0.5) * spread * 1.3;
      blob(values, cols, rows, px, py, rc * 0.45, rc * 0.45, (0.38 + 0.2 * hash(seed + n * 7)) * life);
    }
    return;
  }
  const running = state === 'running';
  const tone = running ? 0.95 + 0.1 * pulse : 0.66 * (1 - 0.4 * smooth(0, 1, age)) * (1 - smooth(0.6, 0.97, age));
  if (tone <= 0.02) return;
  const grown = r * (1 + 0.45 * age);
  const core = rc * (1 + 0.35 * age);
  const x0 = Math.max(0, Math.floor(x - grown * 3.4)); const x1 = Math.min(cols - 1, Math.ceil(x + grown * 1.6));
  for (let y = 0; y < rows; y++) for (let cx = x0; cx <= x1; cx++) {
    let v = 0;
    // each core is smoke rolled around a still eye: bright rim, darker centre
    for (const side of [-1, 1]) {
      const d = Math.hypot(cx - x, y - (mid + side * grown)) / core;
      v = Math.max(v, Math.exp(-((d - 0.75) ** 2) / 0.18) * 1.0, Math.exp(-d * d) * 0.55);
    }
    // the cap: a thin shell of smoke joining the cores across the front
    const ex = (cx - x) / (grown * 0.85); const ey = (y - mid) / grown;
    const shell = cx > x ? Math.exp(-(((Math.hypot(ex, ey) - 1) * grown) ** 2) / 1.2) * 0.6 : 0;
    // the slower air carried inside, and the thin stem left behind
    const inside = Math.exp(-((ex * ex + ey * ey) ** 2)) * 0.32;
    const behind = cx < x ? Math.exp(-(((y - mid) / (core * 0.5)) ** 2)) * Math.exp(-(x - cx) / (grown * 1.3)) * 0.5 : 0;
    const i = y * cols + cx;
    values[i] = Math.max(values[i], tone * Math.max(v, shell, inside, behind));
  }
}

/** A jet from the nozzle to a forming ring, or the pressure of a waiting retry. */
export function nozzle(values, cols, rows, { to = 0, charge = 0, phase = 0 }) {
  const mid = (rows - 1) / 2;
  for (let x = 0; x < Math.min(cols, Math.max(to, 8)); x++) for (let y = 0; y < rows; y++) {
    const dy = (y - mid) / (0.9 + x * 0.05);
    const i = y * cols + x;
    const jet = x < to ? (0.75 + 0.2 * Math.sin(x * 0.7 - phase)) : 0;
    const held = charge * 0.55 * Math.exp(-x / 3);
    values[i] = Math.max(values[i], Math.exp(-dy * dy) * Math.max(jet, held) * smooth(0, 1.5, x));
  }
}

/** Thins every value out toward the band's edges, so nothing is cut. */
export function settle(values, cols, rows) {
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    values[y * cols + x] *= (1 - smooth(cols * 0.88, cols - 2, x)) * smooth(0, 1.5, y) * smooth(0, 1.5, rows - 1 - y);
  }
  return values;
}

/** Atkinson error diffusion onto the four inks, into an ImageData. */
export function paint(ink, cols, rows, image) {
  const e = Float32Array.from(ink);
  const push = (x, y, value) => { if (x >= 0 && x < cols && y < rows) e[y * cols + x] += value; };
  for (let y = 0; y < rows; y++) {
    const dir = y % 2 ? -1 : 1;
    for (let n = 0; n < cols; n++) {
      const x = dir > 0 ? n : cols - 1 - n;
      const i = y * cols + x;
      let best = 0;
      for (let l = 1; l < LEVELS.length; l++) if (Math.abs(LEVELS[l] - e[i]) < Math.abs(LEVELS[best] - e[i])) best = l;
      const [r, g, b] = INKS[best];
      image.data[i * 4] = r; image.data[i * 4 + 1] = g; image.data[i * 4 + 2] = b; image.data[i * 4 + 3] = 255;
      const err = (e[i] - LEVELS[best]) / 8;
      push(x + dir, y, err); push(x + 2 * dir, y, err);
      push(x - dir, y + 1, err); push(x, y + 1, err); push(x + dir, y + 1, err);
      push(x, y + 2, err);
    }
  }
  return image;
}

/**
 * The whole band for one job at time `now`: every attempt of its recent
 * runs as a ring, placed by when it ended, over `windowMs`.
 */
export function band(cols, rows, { runs, now, windowMs, phase = 0 }) {
  const values = new Float32Array(cols * rows);
  const travel = cols * 0.9;
  let jet = 0; let charge = 0;
  for (const run of runs) {
    if (run.state === 'retrying' && run.nextAttemptAt) {
      const last = run.attempts.at(-1);
      const wait = run.nextAttemptAt - (last?.endedAt ?? now);
      charge = Math.max(charge, wait > 0 ? smooth(0, 1, 1 - (run.nextAttemptAt - now) / wait) : 1);
    }
    for (const attempt of run.attempts) {
      const r = sizeOf((attempt.endedAt ?? now) - attempt.startedAt) * rows;
      if (attempt.state === 'running') {
        const x = 2 + r * 0.9;
        jet = Math.max(jet, x);
        ring(values, cols, rows, { x, r, state: 'running', pulse: Math.sin(phase * 0.8) });
        continue;
      }
      const age = (now - attempt.endedAt) / windowMs;
      if (age < 0 || age > 1) continue;
      const x = 2 + r * 0.9 + age * travel;
      ring(values, cols, rows, { x, r, age, state: attempt.state, seed: run.id * 13 + attempt.n });
    }
  }
  nozzle(values, cols, rows, { to: jet, charge, phase });
  return settle(values, cols, rows);
}
