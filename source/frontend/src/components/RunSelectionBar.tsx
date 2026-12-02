/**
 * RunSelectionBar — bulk-download selection toolbar for the suite detail
 * run list.
 *
 * Owns the select-all-completed / clear / download orchestration so the
 * host page (EvalSuiteDetail) only mounts it and holds the selected-id
 * state. Download assembly is delegated to the bulkResultDownload service
 * (never raw fetch). Hidden entirely when the list has no completed runs.
 */

import { useState } from 'react';
import type { EvalJob } from '../services/evalApi';
import {
  downloadSelectedRunResults,
  buildSessionMetadata,
  SKIP_REASON_LABELS,
} from '../services/bulkResultDownload';
import type { SkippedRun } from '../services/bulkResultDownload';

interface RunSelectionBarProps {
  suiteName: string;
  jobs: EvalJob[];
  /** Ids of currently selected runs (owned by the host page). */
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
}

function RunSelectionBar({
  suiteName,
  jobs,
  selectedIds,
  onSelectionChange,
}: RunSelectionBarProps) {
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [skipNotice, setSkipNotice] = useState<SkippedRun[] | null>(null);

  const completedJobs = jobs.filter((j) => j.status === 'COMPLETED');
  const selectedCompleted = completedJobs.filter((j) => selectedIds.includes(j.id));
  const allCompletedSelected =
    completedJobs.length > 0 && selectedCompleted.length === completedJobs.length;

  // Hidden state: no download affordance when nothing is completed.
  if (completedJobs.length === 0) return null;

  const handleSelectAllCompleted = () => {
    if (allCompletedSelected) {
      onSelectionChange([]);
    } else {
      onSelectionChange(completedJobs.map((j) => j.id));
    }
  };

  const handleDownload = async () => {
    if (downloading || selectedCompleted.length === 0) return;
    setDownloading(true);
    setSkipNotice(null);
    try {
      const result = await downloadSelectedRunResults({
        suiteName,
        runs: selectedCompleted.map((job) => ({
          jobId: job.id,
          label: job.config?.testName || '',
          sessionMetadata: buildSessionMetadata(job),
        })),
        onProgress: (current, total) => setProgress({ current, total }),
      });
      if (result.skipped.length > 0) {
        setSkipNotice(result.skipped);
      }
    } catch {
      // Unexpected total failure (e.g. zip generation itself): list every
      // selected run rather than failing silently. Rendered through
      // SKIP_REASON_LABELS as "Download failed".
      setSkipNotice(
        selectedCompleted.map((job) => ({
          jobId: job.id,
          label: job.config?.testName || job.id,
          reason: 'fetch-error' as const,
        })),
      );
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  };

  return (
    <div data-testid="run-selection-bar" style={{ marginBottom: '12px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          padding: '8px 12px',
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: '8px',
        }}
      >
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '13px',
            color: '#475569',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            data-testid="select-all-completed"
            aria-label="Select all completed runs"
            checked={allCompletedSelected}
            ref={(el) => {
              if (el) {
                el.indeterminate = selectedCompleted.length > 0 && !allCompletedSelected;
              }
            }}
            onChange={handleSelectAllCompleted}
          />
          Select all completed
        </label>
        <span data-testid="selection-count" style={{ fontSize: '13px', color: '#64748b' }}>
          {selectedCompleted.length} selected
        </span>
        {selectedCompleted.length > 0 && (
          <button
            type="button"
            data-testid="clear-selection"
            onClick={() => onSelectionChange([])}
            style={{
              padding: '4px 10px',
              background: 'white',
              border: '1px solid #e2e8f0',
              borderRadius: '6px',
              fontSize: '12px',
              color: '#475569',
              cursor: 'pointer',
            }}
          >
            Clear
          </button>
        )}
        <button
          type="button"
          data-testid="download-selected"
          onClick={handleDownload}
          disabled={downloading || selectedCompleted.length === 0}
          aria-live="polite"
          style={{
            marginLeft: 'auto',
            padding: '6px 14px',
            background: '#6366f1',
            color: 'white',
            border: 'none',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: 600,
            cursor: downloading || selectedCompleted.length === 0 ? 'not-allowed' : 'pointer',
            opacity: downloading || selectedCompleted.length === 0 ? 0.5 : 1,
          }}
        >
          {downloading && progress
            ? `Preparing ${progress.current} of ${progress.total}...`
            : `Download selected (${selectedCompleted.length})`}
        </button>
      </div>
      {skipNotice && skipNotice.length > 0 && (
        <div
          data-testid="bulk-download-skip-notice"
          role="alert"
          style={{
            marginTop: '8px',
            padding: '10px 12px',
            background: '#fffbeb',
            border: '1px solid #fcd34d',
            borderRadius: '8px',
            fontSize: '13px',
            color: '#92400e',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>
              {skipNotice.length} run{skipNotice.length === 1 ? '' : 's'} could not be included:
            </strong>
            <button
              type="button"
              data-testid="dismiss-skip-notice"
              onClick={() => setSkipNotice(null)}
              style={{
                background: 'none',
                border: 'none',
                color: '#92400e',
                cursor: 'pointer',
                fontSize: '14px',
                lineHeight: 1,
              }}
              title="Dismiss"
            >
              ×
            </button>
          </div>
          <ul style={{ margin: '6px 0 0', paddingLeft: '18px' }}>
            {skipNotice.map((run) => (
              <li key={run.jobId}>
                {run.label || run.jobId} — {SKIP_REASON_LABELS[run.reason] ?? run.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default RunSelectionBar;
