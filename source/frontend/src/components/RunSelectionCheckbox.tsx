/**
 * RunSelectionCheckbox — per-row selection checkbox for the suite detail
 * run list.
 *
 * Enabled only on COMPLETED runs; other statuses render a disabled
 * checkbox with the "Available when completed" tooltip. Kept as its own
 * component so the host page's row markup change stays a one-line mount.
 */

import type { EvalJob } from '../services/evalApi';

interface RunSelectionCheckboxProps {
  job: EvalJob;
  checked: boolean;
  onToggle: (jobId: string, checked: boolean) => void;
}

function RunSelectionCheckbox({ job, checked, onToggle }: RunSelectionCheckboxProps) {
  const completed = job.status === 'COMPLETED';
  return (
    <input
      type="checkbox"
      data-testid={`run-select-checkbox-${job.id}`}
      aria-label={`Select run ${job.config?.testName || job.id}`}
      checked={completed && checked}
      disabled={!completed}
      title={completed ? undefined : 'Available when completed'}
      onChange={(e) => onToggle(job.id, e.target.checked)}
      onClick={(e) => e.stopPropagation()}
      style={{ cursor: completed ? 'pointer' : 'not-allowed' }}
    />
  );
}

export default RunSelectionCheckbox;
