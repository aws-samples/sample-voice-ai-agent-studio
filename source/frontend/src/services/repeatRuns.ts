import { startEvalJobWithOverride } from './evalApi';
import type { EvalJobConfig } from './evalApi';

// Matches the backend's MAX_BATCH_SIZE for /eval/batches: each run fires an
// async runner Lambda, so the same fan-out bound applies here.
export const MAX_REPEAT_RUNS = 10;

export interface RepeatRunFailure {
  runNumber: number;
  testName: string;
  error: string;
}

export interface RepeatRunsResult {
  requested: number;
  started: number;
  failures: RepeatRunFailure[];
}

export function clampRunCount(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_REPEAT_RUNS, Math.max(1, Math.trunc(value)));
}

/**
 * Start N eval runs of an identical configuration, sequentially.
 *
 * Each run reuses the existing single-run creation path
 * (startEvalJobWithOverride) so server-side validation and suite association
 * behave exactly as a manual run. When count > 1 each run's testName gets a
 * " (k/N)" suffix so runs are distinguishable in the run list. A failed run is
 * recorded by name and the loop continues, so one rejection never silently
 * drops the rest.
 */
export async function startRepeatedRuns(
  config: EvalJobConfig,
  agentConfigOverride: Record<string, unknown>,
  suiteId: string,
  agentId: string,
  count: number,
  onProgress?: (completed: number, total: number) => void,
): Promise<RepeatRunsResult> {
  const total = clampRunCount(count);
  const failures: RepeatRunFailure[] = [];
  let started = 0;

  for (let i = 1; i <= total; i++) {
    const testName = total > 1 ? `${config.testName} (${i}/${total})` : config.testName;
    try {
      await startEvalJobWithOverride(
        { ...config, testName },
        agentConfigOverride,
        suiteId,
        '',
        agentId,
      );
      started += 1;
    } catch (err) {
      failures.push({
        runNumber: i,
        testName,
        error: err instanceof Error ? err.message : 'Failed to start eval',
      });
    }
    onProgress?.(i, total);
  }

  return { requested: total, started, failures };
}
