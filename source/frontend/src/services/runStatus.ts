import type { EvalJob } from './evalApi';

// The eval-runner Lambda has a hard 15-minute timeout. If it is killed there
// (a stalled session), no FAILED status is ever written and the job stays
// RUNNING/EVALUATING forever. The runner refreshes `updatedAt` on every status
// write, so an active job whose record has not been touched for longer than
// the Lambda could possibly still be running is provably stalled.
export const STALL_THRESHOLD_MS = 16 * 60 * 1000;

const ACTIVE_STATUSES = new Set(['PENDING', 'RUNNING', 'EVALUATING']);

/**
 * True when a job claims to be active but its record has not been updated for
 * longer than the runner Lambda's maximum lifetime — the backend process is
 * gone and the status will never advance on its own.
 */
export function isStalledRun(job: EvalJob, now: number = Date.now()): boolean {
  if (!ACTIVE_STATUSES.has(job.status)) return false;
  const lastTouch = Date.parse(job.updatedAt || job.createdAt || '');
  if (Number.isNaN(lastTouch)) return false;
  return now - lastTouch > STALL_THRESHOLD_MS;
}
