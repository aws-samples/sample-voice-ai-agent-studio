/**
 * Bulk result download service.
 *
 * Client-side only: loops the EXISTING per-run results endpoint
 * (GET /eval/jobs/{id}/results) sequentially through the service layer
 * (no new backend surface), assembles ONE zip in the browser with JSZip,
 * and triggers the download via an object URL.
 *
 * Zip layout:
 *   <suite-name>-results-<YYYYMMDD-HHmmssZ>.zip   (UTC stamp)
 *     manifest.json               (folder → full jobId map + skipped runs)
 *     <label>-<jobId-first-8>/    (sanitized to [A-Za-z0-9_-])
 *       evaluation.json
 *       transcript.txt
 *       interaction_log.json
 *       session_metadata.json
 *
 * Folder names keep the label first and truncate the jobId to 8 chars: a
 * <full-uuid>-<label> form (36 + up to 100 chars) would push extracted paths
 * past Windows' 260-char MAX_PATH. Full jobIds live in manifest.json and each
 * folder's session_metadata.json, so dedup/traceability is a one-file scan.
 * A run folder name never exceeds 59 characters INCLUDING any collision
 * suffix: only the label is truncated to hold the bound, and in-zip
 * uniqueness is checked case-insensitively (Windows extraction).
 *
 * No audio files ever land in the zip. Runs whose results cannot be
 * retrieved (or that return no result files at all) are skipped and named
 * in the returned skip list with an enumerated reason — never a silent
 * empty folder.
 *
 * Note on session_metadata.json: the existing results endpoint does not
 * expose the S3 session_metadata.json object, and this feature makes no
 * backend storage change. The file is ALWAYS synthesized client-side from
 * the canonical job record (DynamoDB-backed EvalJob fields) with a
 * deterministic camelCase key set, explicit nulls, and a metadataSource
 * provenance marker. Runner-persisted S3 files are never read for this nor
 * modified.
 */

import JSZip from 'jszip';
import { getEvalResults } from './evalApi';
import type { EvalJob, EvalResults } from './evalApi';

// --- Types ---

export interface SelectedRun {
  jobId: string;
  /** Human-readable label (test name); may be empty. */
  label: string;
  /** Content written to the run folder's session_metadata.json. */
  sessionMetadata: Record<string, unknown>;
}

/**
 * Why a run was left out of the zip:
 * - 'no-results'  — the endpoint said no results exist, or every file field
 *                   came back null with no read failure reported.
 * - 'read-failed' — every file field is null and at least one file read
 *                   failed server-side (distinct from absence).
 * - 'fetch-error' — the HTTP call itself failed (network, 403, unknown job,
 *                   not-yet-completed, 5xx — anything but the endpoint's
 *                   "No results available").
 */
export type SkipReason = 'no-results' | 'read-failed' | 'fetch-error';

/** Human display strings for the three skip reasons. */
export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  'no-results': 'No result files',
  'read-failed': 'Result files unreadable',
  'fetch-error': 'Download failed',
};

export interface SkippedRun {
  jobId: string;
  label: string;
  reason: SkipReason;
}

/** One included run's manifest entry (additive failedFiles when non-empty). */
export interface ManifestRunEntry {
  jobId: string;
  label: string;
  /** File fields whose fileStatus was read-failed; present only when non-empty. */
  failedFiles?: string[];
}

export interface BulkDownloadResult {
  zipFileName: string;
  /** Number of runs whose folder landed in the zip. */
  included: number;
  /** Runs left out of the zip, each with an enumerated reason. */
  skipped: SkippedRun[];
}

export interface BulkDownloadOptions {
  suiteName: string;
  runs: SelectedRun[];
  /** Called as each run starts: current is 1-based ("Preparing k of N"). */
  onProgress?: (current: number, total: number) => void;
  /** Injectable for tests; defaults to the shared service-layer function. */
  fetchResults?: (jobId: string) => Promise<EvalResults>;
  /** Injectable clock for deterministic zip names in tests. */
  now?: Date;
  /** Injectable download trigger for tests; defaults to the browser anchor path. */
  saveBlob?: (blob: Blob, fileName: string) => void;
}

// --- Naming / sanitization ---

const MAX_NAME_PART_LENGTH = 50;

/** How much of the jobId lands in the folder name — uniqueness only needs to
 * hold within one zip; collisions get a numeric suffix in the main loop. */
const JOB_ID_PREFIX_LENGTH = 8;

/** Total run-folder-name bound, INCLUDING any collision suffix. */
const MAX_FOLDER_NAME_LENGTH = 59;

/**
 * Reduce a folder/file name part to extractor-safe ASCII: every character
 * outside [A-Za-z0-9_-] becomes a hyphen, runs of hyphens collapse, leading
 * and trailing hyphens/underscores are trimmed, and the part is capped at
 * 50 characters. An empty result falls back to "unnamed".
 */
export function sanitizeNamePart(input: string): string {
  const cleaned = input
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, MAX_NAME_PART_LENGTH);
  return cleaned || 'unnamed';
}

/** Folder per run: `<label>-<jobId-first-8>`, both parts sanitized; label optional. */
export function buildRunFolderName(jobId: string, label: string): string {
  const idPart = sanitizeNamePart(jobId).slice(0, JOB_ID_PREFIX_LENGTH);
  const labelPart = label.trim() ? sanitizeNamePart(label) : '';
  return labelPart ? `${labelPart}-${idPart}` : idPart;
}

/**
 * Build a run folder name that is unique within one zip under the total
 * 59-character bound. Collisions append `-N` (N starts at 2); only the
 * LABEL is truncated to keep `<label>-<jobId8>-N` within the bound, a
 * trailing '-'/'_' left by truncation is re-trimmed, and uniqueness is
 * re-checked CASE-INSENSITIVELY (Windows extraction) until the name is
 * unique. Terminates because N strictly grows and names embed distinct
 * jobId8 prefixes; a label fully consumed by truncation falls back to the
 * bare `<jobId8>[-N]` form.
 *
 * `usedLowercase` holds the lowercased names already assigned in this zip;
 * the caller adds the returned name's lowercase form after use.
 */
export function buildUniqueRunFolderName(
  jobId: string,
  label: string,
  usedLowercase: ReadonlySet<string>,
): string {
  const idPart = sanitizeNamePart(jobId).slice(0, JOB_ID_PREFIX_LENGTH);
  const fullLabelPart = label.trim() ? sanitizeNamePart(label) : '';

  const compose = (suffix: number | null): string => {
    const suffixPart = suffix === null ? '' : `-${suffix}`;
    let labelPart = fullLabelPart;
    if (labelPart) {
      const maxLabel = MAX_FOLDER_NAME_LENGTH - idPart.length - 1 - suffixPart.length;
      if (labelPart.length > maxLabel) {
        // Truncate ONLY the label, then re-trim any trailing '-'/'_' the cut
        // left behind (no '<label->-<jobId8>' artifacts).
        labelPart = labelPart.slice(0, Math.max(maxLabel, 0)).replace(/[-_]+$/g, '');
      }
    }
    return labelPart ? `${labelPart}-${idPart}${suffixPart}` : `${idPart}${suffixPart}`;
  };

  let name = compose(null);
  for (let suffix = 2; usedLowercase.has(name.toLowerCase()); suffix++) {
    name = compose(suffix);
  }
  return name;
}

/** Zip file name: `<suite-name>-results-<YYYYMMDD-HHmmssZ>.zip` (UTC). */
export function buildZipFileName(suiteName: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  return `${sanitizeNamePart(suiteName)}-results-${stamp}.zip`;
}

// --- Session metadata synthesis ---

/**
 * Build the session_metadata.json content for one run from its canonical
 * job record: ALWAYS client-synthesized, deterministic camelCase key set
 * matching the API boundary one-to-one, explicit nulls for unknown values,
 * and an explicit provenance marker. The runner's own S3-side snake_case
 * metadata never reaches the client and is never modified.
 */
export function buildSessionMetadata(job: EvalJob): Record<string, unknown> {
  return {
    metadataSource: 'client-synthesized',
    jobId: job.id,
    testName: job.config?.testName ?? '',
    status: job.status,
    suiteId: job.suiteId ?? null,
    agentId: job.agentId,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt ?? null,
    completedAt: job.completedAt ?? null,
    config: job.config ?? null,
    summary: job.summary ?? null,
  };
}

// --- Download trigger ---

/** Save a blob through a temporary object URL + anchor click. */
export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// --- Main entry point ---

/** The three fixed result file fields, in payload order. */
const RESULT_FILE_FIELDS = ['evaluation', 'transcript', 'interactionLog'] as const;

/** The endpoint's existing empty-results message; the thrown Error carries no
 * status code (apiRequest throws plain Errors), so this exact message text is
 * the only way to tell "no results" apart from other HTTP failures. */
const NO_RESULTS_MESSAGE = 'No results available';

/**
 * Fetch each selected run's results sequentially, assemble one zip, and
 * trigger the browser download. Returns the included/skipped tally.
 * When every run is skipped, no zip is generated or downloaded.
 */
export async function downloadSelectedRunResults(
  options: BulkDownloadOptions,
): Promise<BulkDownloadResult> {
  const {
    suiteName,
    runs,
    onProgress,
    fetchResults = getEvalResults,
    now = new Date(),
    saveBlob = triggerBrowserDownload,
  } = options;

  const zip = new JSZip();
  const skipped: SkippedRun[] = [];
  let included = 0;
  const total = runs.length;
  // Folder name → full run identity, written to the zip-root manifest so
  // dedup across many extracted zips is a one-file scan (folder names carry
  // only the first 8 chars of the jobId).
  const manifestRuns: Record<string, ManifestRunEntry> = {};
  // Lowercased names already used in this zip (case-insensitive uniqueness:
  // Windows extracts case-insensitively).
  const usedFolderNames = new Set<string>();

  for (let i = 0; i < total; i++) {
    const run = runs[i];
    onProgress?.(i + 1, total);

    let results: EvalResults;
    try {
      results = await fetchResults(run.jobId);
    } catch (err) {
      // Recoverable per-run failure: record it by name and keep going.
      // The endpoint's "No results available" is absence, not failure;
      // every other thrown error (including "Job not found", "Job not yet
      // completed", "Access denied", network/5xx) is a fetch-error.
      const isNoResults = err instanceof Error && err.message === NO_RESULTS_MESSAGE;
      skipped.push({
        jobId: run.jobId,
        label: run.label,
        reason: isNoResults ? 'no-results' : 'fetch-error',
      });
      continue;
    }

    const hasEvaluation = results.evaluation !== null && results.evaluation !== undefined;
    const hasTranscript = typeof results.transcript === 'string';
    const hasInteractionLog =
      results.interactionLog !== null && results.interactionLog !== undefined;

    // File fields the server marked read-failed (legacy servers send no
    // fileStatus map — absence of the map, or of a key, implies 'ok'/absent).
    const failedFiles = RESULT_FILE_FIELDS.filter(
      (field) => results.fileStatus?.[field] === 'read-failed',
    );

    if (!hasEvaluation && !hasTranscript && !hasInteractionLog) {
      // Never write a silently empty folder. Absence and failure are
      // distinct outcomes: all-null WITH a read failure is read-failed;
      // all-null without one is no-results.
      skipped.push({
        jobId: run.jobId,
        label: run.label,
        reason: failedFiles.length > 0 ? 'read-failed' : 'no-results',
      });
      continue;
    }

    // One folder per run; only the four result files, never audio.
    // Unique within the zip under the 59-char bound.
    const folderName = buildUniqueRunFolderName(run.jobId, run.label, usedFolderNames);
    const folder = zip.folder(folderName);
    if (!folder) {
      // Client-side zip assembly failure: surfaced under the generic
      // download-failure reason (the manifest reason set is a closed enum).
      skipped.push({ jobId: run.jobId, label: run.label, reason: 'fetch-error' });
      continue;
    }
    usedFolderNames.add(folderName.toLowerCase());
    const entry: ManifestRunEntry = { jobId: run.jobId, label: run.label };
    if (failedFiles.length > 0) {
      // Partial run: included, with the unreadable file fields named on its
      // manifest entry (additive field, only when non-empty).
      entry.failedFiles = failedFiles;
    }
    manifestRuns[folderName] = entry;
    if (hasEvaluation) {
      folder.file('evaluation.json', JSON.stringify(results.evaluation, null, 2));
    }
    if (hasTranscript) {
      folder.file('transcript.txt', results.transcript as string);
    }
    if (hasInteractionLog) {
      folder.file('interaction_log.json', JSON.stringify(results.interactionLog, null, 2));
    }
    folder.file('session_metadata.json', JSON.stringify(run.sessionMetadata, null, 2));
    included++;
  }

  // ONE captured UTC instant renders both the zip filename stamp and the
  // manifest's generatedAt.
  const zipFileName = buildZipFileName(suiteName, now);

  if (included === 0) {
    // Total failure: nothing retrievable, so no empty archive is produced.
    return { zipFileName, included, skipped };
  }

  zip.file(
    'manifest.json',
    JSON.stringify(
      { suiteName, generatedAt: now.toISOString(), runs: manifestRuns, skipped },
      null,
      2,
    ),
  );

  const blob = await zip.generateAsync({ type: 'blob' });
  saveBlob(blob, zipFileName);
  return { zipFileName, included, skipped };
}
