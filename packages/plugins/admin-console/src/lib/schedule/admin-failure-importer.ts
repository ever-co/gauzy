import { Injectable } from '@nestjs/common';
import { AdminDeadLetterStoreService } from '../dead-letters/admin-dead-letter-store.service';
import { IAdminErrorOccurrenceDraft } from '../errors/admin-errors.types';
import { ErrorOccurrenceSink } from '../errors/error-occurrence.sink';
import { deadLetterDraftOf, failedRunDraftOf } from '../errors/failure-occurrences';
import { AdminJobLedgerService } from '../jobs/admin-job-ledger.service';
import { messageOf } from './repeating-pass';

/** How many of a job's failed attempts a pass reads at most: a job with more stays noted for the next pass. */
export const FAILED_ATTEMPTS_PER_PASS = 100;

/** How many dead letters a pass reads at most. */
export const DEAD_LETTERS_PER_PASS = 100;

/** How far back a process's first pass reads the dead letters, so a restart loses none of the day's. */
export const DEAD_LETTER_LOOKBACK_MS = 24 * 60 * 60_000;

/** A failure, with when it happened. */
interface ITimedFailure<T> {
	readonly row: T;
	readonly id: string;
	readonly time: number;
}

/** The instant up to which a source's failures were handed in, and the ones handed in at that very instant. */
class HandedUntil {
	private at: number;
	private idsAt = new Set<string>();

	constructor(start: number) {
		this.at = start;
	}

	since(): Date {
		return new Date(this.at);
	}

	/** The failures handed in at the mark instant, which a read from that instant leaves out. */
	passed(): string[] {
		return [...this.idsAt];
	}

	isNew(id: string, time: number): boolean {
		if (time > this.at) {
			return true;
		}
		return time === this.at && !this.idsAt.has(id);
	}

	note(id: string, time: number): void {
		if (time < this.at) {
			return;
		}
		if (time > this.at) {
			this.at = time;
			this.idsAt = new Set();
		}
		this.idsAt.add(id);
	}
}

function oldestFirst<T>(left: ITimedFailure<T>, right: ITimedFailure<T>): number {
	return left.time - right.time;
}

/**
 * Hands the error log's sink the failures the worker's ledgers record: each failed attempt of a scheduled job, read
 * once the job's run is over, and each dead letter filed. The occurrence of each takes the row's own id, so a failure
 * read by two worker nodes, or twice by one, is written once.
 *
 * Each source has its own mark, and only what failed past it is read, in pages: a job's attempts that failed after
 * this process started, and the dead letters filed from the day before it started. What it hands in waits in the
 * sink's buffer for the next flush.
 */
@Injectable()
export class AdminFailureImporter {
	private readonly startedAt = Date.now();
	private readonly jobsOver = new Set<string>();
	private readonly runsHanded = new Map<string, HandedUntil>();
	private readonly lettersHanded = new HandedUntil(this.startedAt - DEAD_LETTER_LOOKBACK_MS);

	constructor(
		private readonly ledger: AdminJobLedgerService,
		private readonly deadLetters: AdminDeadLetterStoreService,
		private readonly sink: ErrorOccurrenceSink
	) {}

	/** Notes a job whose run is over, so the next pass reads its failed attempts. */
	noteRunOver(jobId: string): void {
		this.jobsOver.add(jobId);
	}

	/**
	 * Hands in the failed attempts of the jobs whose run is over, then the dead letters filed since the last pass.
	 * Reads nothing where the deployment did not switch capture on: the sink would take none of it.
	 *
	 * @throws Error when a read fails: a job not read stays noted, and the dead letters are read on the next pass.
	 */
	async importFailures(): Promise<void> {
		if (!this.sink.isCapturing()) {
			return;
		}
		await this.importFailedRuns();
		await this.importDeadLetters();
	}

	/** A job's notice is taken before its read, so a run that ends during the read is noted again for the next pass. */
	private async importFailedRuns(): Promise<void> {
		for (const jobId of [...this.jobsOver]) {
			this.jobsOver.delete(jobId);
			let readToTheEnd: boolean;
			try {
				readToTheEnd = await this.importFailedRunsOf(jobId);
			} catch (error) {
				this.jobsOver.add(jobId);
				throw new Error(`the failed runs of "${jobId}" were not read: ${messageOf(error)}`, { cause: error });
			}
			if (!readToTheEnd) {
				this.jobsOver.add(jobId);
			}
		}
	}

	/** @returns Whether every failed attempt past the job's mark was read: a full page leaves more to read. */
	private async importFailedRunsOf(jobId: string): Promise<boolean> {
		const handed = this.runsHandedOf(jobId);
		const attempts = await this.ledger.listFailedAttemptsSince(
			jobId,
			handed.since(),
			FAILED_ATTEMPTS_PER_PASS,
			handed.passed()
		);
		const release = this.sink.currentRelease();
		const failed = attempts.map((run) => ({
			row: run,
			id: String(run.id),
			time: new Date(run.finishedAt ?? run.startedAt).getTime()
		}));
		this.handIn(failed, handed, (run) => failedRunDraftOf(run, release));
		return attempts.length < FAILED_ATTEMPTS_PER_PASS;
	}

	private async importDeadLetters(): Promise<void> {
		const letters = await this.deadLetters.listFailedSince(
			this.lettersHanded.since(),
			DEAD_LETTERS_PER_PASS,
			this.lettersHanded.passed()
		);
		const release = this.sink.currentRelease();
		const timed = letters.map((letter) => ({
			row: letter,
			id: String(letter.id),
			time: new Date(letter.failedAt).getTime()
		}));
		this.handIn(timed, this.lettersHanded, (letter) => deadLetterDraftOf(letter, release));
	}

	private runsHandedOf(jobId: string): HandedUntil {
		const stored = this.runsHanded.get(jobId);
		if (stored) {
			return stored;
		}
		const handed = new HandedUntil(this.startedAt);
		this.runsHanded.set(jobId, handed);
		return handed;
	}

	/** Hands the sink the failures not handed in yet, oldest first, and moves the source's mark past them. */
	private handIn<T>(
		failures: ITimedFailure<T>[],
		handed: HandedUntil,
		draftOf: (row: T) => IAdminErrorOccurrenceDraft
	): void {
		const fresh = failures.filter((failure) => handed.isNew(failure.id, failure.time));
		fresh.sort(oldestFirst);
		for (const failure of fresh) {
			this.sink.take(() => draftOf(failure.row));
			handed.note(failure.id, failure.time);
		}
	}
}
