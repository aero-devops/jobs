// A stand-in for real work, used by the demo jobs.
//
//   node work.mjs <seconds> [--fail-until <attempt>]
//
// Works for <seconds>, printing a line each second, then exits 0. With
// --fail-until N, attempts before N fail partway through with exit code 1,
// so a job with retries succeeds on attempt N. Aero Jobs sets AERO_ATTEMPT.
const seconds = Number(process.argv[2] ?? 3);
const failIndex = process.argv.indexOf('--fail-until');
const failUntil = failIndex > 0 ? Number(process.argv[failIndex + 1]) : 0;
const attempt = Number(process.env.AERO_ATTEMPT ?? 1);
const failing = attempt < failUntil;

console.log(`${process.env.AERO_JOB ?? 'work'} run ${process.env.AERO_RUN ?? '-'} attempt ${attempt}: ${seconds} s of work`);
for (let s = 1; s <= seconds; s++) {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  if (failing && s >= Math.ceil(seconds / 2)) {
    console.error(`Lost the connection after ${s} s`);
    process.exit(1);
  }
  console.log(`${s}/${seconds}`);
}
console.log('Done');
