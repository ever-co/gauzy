import { DocumentKindEnum, DocumentKnowledgeStatusEnum, DocumentStatusEnum } from '@gauzy/contracts';

/** The action the recovery sweep takes for one stale row. */
export type RecoveryAction = 'reenqueue-extract' | 'mark-failed' | 'reenqueue-chunk' | null;

/** Thresholds consumed by the pure recovery predicate. */
export interface IRecoveryThresholds {
	/** UPLOADED rows older than this (minutes) are re-enqueued. */
	uploadedStaleMinutes: number;
	/** PROCESSING / knowledge QUEUED-INDEXING rows older than this (minutes) are re-enqueued. */
	stuckThresholdMinutes: number;
	/** PROCESSING rows stuck longer than this (hours) flip to FAILED instead. */
	failAfterHours: number;
	/** PROCESSING rows restarted this often without an end flip to FAILED instead. */
	maxRecoveryRuns: number;
}

/** What the sweep keeps on a row whose extraction it restarted (`metadata.recovery`). */
export interface IRecoveryRecord {
	/** The document version the runs belong to: a new file starts from zero. */
	version?: number;
	/** The start of the last run that was counted, so that one run is counted once however many sweeps see it. */
	runStartedAt: string;
	runs: number;
}

/** The row shape the predicate inspects (structural — entity-independent, unit-testable). */
export interface IRecoveryCandidate {
	kind: DocumentKindEnum;
	status: DocumentStatusEnum;
	knowledgeStatus: DocumentKnowledgeStatusEnum;
	/** Optional to mirror the entity's base-class timestamp; a missing value skips the row. */
	updatedAt?: Date | string;
	version?: number;
	metadata?: unknown;
}

/** The metadata of a row as an object. */
function metadataOf(row: IRecoveryCandidate): Record<string, unknown> {
	if (row.metadata && typeof row.metadata === 'object') {
		return row.metadata as Record<string, unknown>;
	}
	return {};
}

/**
 * Counts the runs of an extraction that ended without a result. Every run starts by touching the row, so the age of
 * the row alone never tells a file that ends the process each time from one that was interrupted once.
 *
 * @param row The `PROCESSING` row.
 * @returns The record to keep on the row; `runs` includes the run that is stuck now.
 */
export function countRecoveryRun(row: IRecoveryCandidate): IRecoveryRecord {
	const runStartedAt = new Date(row.updatedAt ?? 0).toISOString();
	const previous = metadataOf(row).recovery as IRecoveryRecord | undefined;

	if (!previous || previous.version !== row.version) {
		return { version: row.version, runStartedAt, runs: 1 };
	}
	if (previous.runStartedAt === runStartedAt) {
		return previous;
	}
	return { version: row.version, runStartedAt, runs: previous.runs + 1 };
}

/** The metadata of a row without what the sweep keeps there: for a row that came to an end. */
export function withoutRecoveryRecord(row: IRecoveryCandidate): Record<string, unknown> {
	const metadata = { ...metadataOf(row) };
	delete metadata.recovery;
	return metadata;
}

/**
 * The pure recovery predicate — given one document row and the current time, decides
 * what the sweep should do. Deterministic and side-effect free (unit-tested directly).
 *
 * Rules (§7.5 of the backend spec):
 * 1. FILE in `UPLOADED` older than the stale window with no live job → re-enqueue extract
 *    (covers enqueue-lost races when Redis was briefly unavailable at upload time).
 * 2. `PROCESSING` whose `updatedAt` is older than the stuck threshold → re-enqueue
 *    extract (mid-run crash); stuck beyond the fail-after window, or restarted more than
 *    `maxRecoveryRuns` times → flip to `FAILED`.
 * 3. Knowledge `QUEUED`/`INDEXING` stale by the same rule (content pipeline already done)
 *    → re-enqueue from chunk.
 *
 * @param row The (partial) document row.
 * @param now The evaluation instant.
 * @param thresholds The staleness thresholds.
 * @returns The action to take, or null to leave the row alone.
 */
export function classifyRecoveryAction(
	row: IRecoveryCandidate,
	now: Date,
	thresholds: IRecoveryThresholds
): RecoveryAction {
	// No timestamp → cannot judge staleness; leave the row alone.
	if (!row.updatedAt) {
		return null;
	}
	const updatedAt = new Date(row.updatedAt).getTime();
	const ageMinutes = (now.getTime() - updatedAt) / 60_000;

	if (row.status === DocumentStatusEnum.PROCESSING) {
		if (ageMinutes >= thresholds.failAfterHours * 60) {
			return 'mark-failed';
		}
		if (ageMinutes >= thresholds.stuckThresholdMinutes) {
			if (countRecoveryRun(row).runs > thresholds.maxRecoveryRuns) {
				return 'mark-failed';
			}
			return 'reenqueue-extract';
		}
		return null;
	}

	if (row.kind === DocumentKindEnum.FILE && row.status === DocumentStatusEnum.UPLOADED) {
		return ageMinutes >= thresholds.uploadedStaleMinutes ? 'reenqueue-extract' : null;
	}

	if (
		row.status === DocumentStatusEnum.READY &&
		(row.knowledgeStatus === DocumentKnowledgeStatusEnum.QUEUED ||
			row.knowledgeStatus === DocumentKnowledgeStatusEnum.INDEXING)
	) {
		return ageMinutes >= thresholds.stuckThresholdMinutes ? 'reenqueue-chunk' : null;
	}

	return null;
}
