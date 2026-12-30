/**
 * The worker's failures as error occurrences: each failed attempt of a job whose run is over and each dead letter is
 * handed to the sink once, oldest first, and nothing that failed before the mark of its source.
 *
 * `@gauzy/core` is the kernel's CRUD base and the few parts the services and the scrubber use: its barrel boots the
 * whole application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/database-error')
}));

import {
	AdminErrorKind,
	DeadLetterStatus,
	IJobDeadLetter,
	IJobExecution,
	JobExecutionStatus,
	JobTrigger
} from '@gauzy/contracts';
import { AdminDeadLetterStoreService } from '../dead-letters/admin-dead-letter-store.service';
import { ADMIN_ERROR_CAPTURE_ENV } from '../errors/admin-error-capture-switch';
import { ErrorOccurrenceSink } from '../errors/error-occurrence.sink';
import { AdminJobLedgerService } from '../jobs/admin-job-ledger.service';
import {
	AdminFailureImporter,
	DEAD_LETTER_LOOKBACK_MS,
	DEAD_LETTERS_PER_PASS,
	FAILED_ATTEMPTS_PER_PASS
} from './admin-failure-importer';

const REMINDERS = 'invoice-reminders';
const ACME = '11111111-1111-4111-8111-111111111111';
const GLOBEX = '22222222-2222-4222-8222-222222222222';
const START = Date.parse('2026-12-07T09:00:00.000Z');

/** An instant, in seconds after this process started. */
function after(seconds: number): Date {
	return new Date(START + seconds * 1_000);
}

function attempt(id: string, status: JobExecutionStatus, finishedAt: Date | undefined): IJobExecution {
	return {
		id,
		tenantId: ACME,
		jobId: REMINDERS,
		jobName: 'Invoice reminders',
		trigger: JobTrigger.SCHEDULED,
		status,
		attemptCount: 1,
		startedAt: new Date((finishedAt ?? after(0)).getTime() - 1_000),
		finishedAt,
		lastError: 'Error: SMTP refused the message'
	};
}

function letter(id: string, failedAt: Date): IJobDeadLetter {
	return {
		id,
		tenantId: ACME,
		queueName: 'notifications',
		jobName: 'send-email',
		payload: { to: 'marie@example.com' },
		status: DeadLetterStatus.NEW,
		attemptCount: 5,
		failedAt,
		lastError: 'Error: connect ETIMEDOUT'
	};
}

function endOf(run: IJobExecution): number {
	return new Date(run.finishedAt ?? run.startedAt).getTime();
}

function firstEndedFirst(left: IJobExecution, right: IJobExecution): number {
	const byEnd = endOf(left) - endOf(right);
	if (byEnd !== 0) {
		return byEnd;
	}
	return String(left.id).localeCompare(String(right.id));
}

/** The run ledger's attempts per job, newest first, as the ledger answers them. */
class LedgerReads {
	readonly attempts = new Map<string, IJobExecution[]>();
	readonly reads: string[] = [];
	failure: Error | null = null;
	/** What happens once a read took its page and before it answers. */
	afterPageTaken: (() => void) | null = null;

	async listRecentAttempts(jobId: string, limit: number): Promise<IJobExecution[]> {
		this.reads.push(jobId);
		if (this.failure) {
			throw this.failure;
		}
		return (this.attempts.get(jobId) ?? []).slice(0, limit);
	}

	async listFailedAttemptsSince(
		jobId: string,
		since: Date,
		limit: number,
		passedIds: string[] = []
	): Promise<IJobExecution[]> {
		this.reads.push(jobId);
		if (this.failure) {
			throw this.failure;
		}
		const failed = (this.attempts.get(jobId) ?? []).filter((run) => run.status === JobExecutionStatus.FAILED);
		const sinceMark = failed.filter((run) => endOf(run) >= since.getTime());
		const unread = sinceMark.filter((run) => !passedIds.includes(String(run.id)));
		unread.sort(firstEndedFirst);
		const page = unread.slice(0, limit);
		this.afterPageTaken?.();
		return page;
	}
}

/** A run and its retries, all failed, the first started at the given second, newest first as the ledger keeps them. */
function failedAttempts(count: number, firstSecond: number): IJobExecution[] {
	const runs = Array.from({ length: count }, (_, index) =>
		attempt(`run-${String(index).padStart(3, '0')}`, JobExecutionStatus.FAILED, after(firstSecond + index + 1))
	);
	return runs.reverse();
}

/** The dead-letter store, as it answers the letters filed since an instant. */
class LetterReads {
	letters: IJobDeadLetter[] = [];
	readonly asked: Date[] = [];

	async listFailedSince(since: Date, limit: number, passedIds: string[] = []): Promise<IJobDeadLetter[]> {
		this.asked.push(since);
		const filed = this.letters.filter((stored) => stored.failedAt.getTime() >= since.getTime());
		const unread = filed.filter((stored) => !passedIds.includes(String(stored.id)));
		return unread.slice(0, limit);
	}
}

describe('AdminFailureImporter', () => {
	const capture = process.env[ADMIN_ERROR_CAPTURE_ENV];
	let ledger: LedgerReads;
	let letters: LetterReads;
	let sink: ErrorOccurrenceSink;
	let importer: AdminFailureImporter;

	const handedIds = () => sink.drain().map((draft) => draft.occurrence.id);

	beforeEach(() => {
		jest.spyOn(Date, 'now').mockReturnValue(START);
		process.env[ADMIN_ERROR_CAPTURE_ENV] = 'true';
		ledger = new LedgerReads();
		letters = new LetterReads();
		sink = new ErrorOccurrenceSink();
		importer = new AdminFailureImporter(
			ledger as unknown as AdminJobLedgerService,
			letters as unknown as AdminDeadLetterStoreService,
			sink
		);
	});

	afterEach(() => {
		if (capture === undefined) {
			delete process.env[ADMIN_ERROR_CAPTURE_ENV];
		} else {
			process.env[ADMIN_ERROR_CAPTURE_ENV] = capture;
		}
		jest.restoreAllMocks();
	});

	it('reads and hands in nothing while the deployment has not switched capture on', async () => {
		delete process.env[ADMIN_ERROR_CAPTURE_ENV];
		const offSink = new ErrorOccurrenceSink();
		const off = new AdminFailureImporter(
			ledger as unknown as AdminJobLedgerService,
			letters as unknown as AdminDeadLetterStoreService,
			offSink
		);
		ledger.attempts.set(REMINDERS, [attempt('run-1', JobExecutionStatus.FAILED, after(10))]);
		letters.letters = [letter('letter-1', after(5))];

		off.noteRunOver(REMINDERS);
		await off.importFailures();

		expect(ledger.reads).toEqual([]);
		expect(letters.asked).toEqual([]);
		expect(offSink.size()).toBe(0);
	});

	it('hands in each failed attempt of a job whose run is over once, oldest first', async () => {
		ledger.attempts.set(REMINDERS, [
			attempt('run-4', JobExecutionStatus.RUNNING, undefined),
			attempt('run-3', JobExecutionStatus.FAILED, after(30)),
			attempt('run-2', JobExecutionStatus.SUCCEEDED, after(20)),
			attempt('run-1', JobExecutionStatus.FAILED, after(10))
		]);

		importer.noteRunOver(REMINDERS);
		await importer.importFailures();
		const first = sink.drain();
		importer.noteRunOver(REMINDERS);
		await importer.importFailures();

		expect(first.map((draft) => draft.occurrence.id)).toEqual(['run-1', 'run-3']);
		expect(first[0].group.kind).toBe(AdminErrorKind.JOB);
		expect(first[0].occurrence.jobExecutionId).toBe('run-1');
		expect(handedIds()).toEqual([]);
	});

	it('reads no job whose run is not over, and hands in no attempt that failed before this process started', async () => {
		ledger.attempts.set(REMINDERS, [attempt('run-0', JobExecutionStatus.FAILED, after(-1))]);

		await importer.importFailures();
		expect(ledger.reads).toEqual([]);

		importer.noteRunOver(REMINDERS);
		await importer.importFailures();
		expect(ledger.reads).toEqual([REMINDERS]);
		expect(handedIds()).toEqual([]);
	});

	it('keeps a job whose attempts could not be read noted, and reads it on the next pass', async () => {
		ledger.attempts.set(REMINDERS, [attempt('run-1', JobExecutionStatus.FAILED, after(10))]);
		ledger.failure = new Error('connection refused');
		importer.noteRunOver(REMINDERS);

		await expect(importer.importFailures()).rejects.toThrow(
			'the failed runs of "invoice-reminders" were not read: connection refused'
		);
		ledger.failure = null;
		await importer.importFailures();

		expect(handedIds()).toEqual(['run-1']);
	});

	it('reads a job again when another of its runs ends while its attempts are read', async () => {
		const firstRun = attempt('run-1', JobExecutionStatus.FAILED, after(10));
		ledger.attempts.set(REMINDERS, [firstRun]);
		ledger.afterPageTaken = () => {
			ledger.afterPageTaken = null;
			ledger.attempts.set(REMINDERS, [attempt('run-2', JobExecutionStatus.FAILED, after(20)), firstRun]);
			importer.noteRunOver(REMINDERS);
		};
		importer.noteRunOver(REMINDERS);

		await importer.importFailures();
		const first = handedIds();
		await importer.importFailures();

		expect(first).toEqual(['run-1']);
		expect(handedIds()).toEqual(['run-2']);
	});

	it('hands in every failed attempt of a run and its ten retries, the first one included', async () => {
		ledger.attempts.set(REMINDERS, failedAttempts(11, 0));

		importer.noteRunOver(REMINDERS);
		await importer.importFailures();

		const handed = handedIds();
		expect(handed).toHaveLength(11);
		expect(handed[0]).toBe('run-000');
	});

	it("hands in a run that started before another tenant's run of the job and failed after it", async () => {
		const longRun = { ...attempt('run-long', JobExecutionStatus.RUNNING, undefined), startedAt: after(1) };
		const shortRun = {
			...attempt('run-short', JobExecutionStatus.FAILED, after(6)),
			tenantId: GLOBEX,
			startedAt: after(5)
		};
		ledger.attempts.set(REMINDERS, [shortRun, longRun]);
		importer.noteRunOver(REMINDERS);
		await importer.importFailures();
		const first = handedIds();

		const longRunFailed = { ...longRun, status: JobExecutionStatus.FAILED, finishedAt: after(20) };
		ledger.attempts.set(REMINDERS, [shortRun, longRunFailed]);
		importer.noteRunOver(REMINDERS);
		await importer.importFailures();

		expect(first).toEqual(['run-short']);
		expect(handedIds()).toEqual(['run-long']);
	});

	it('reads on past a full page of failed attempts, with the job still noted', async () => {
		ledger.attempts.set(REMINDERS, failedAttempts(FAILED_ATTEMPTS_PER_PASS + 5, 0));
		importer.noteRunOver(REMINDERS);

		await importer.importFailures();
		expect(sink.drain()).toHaveLength(FAILED_ATTEMPTS_PER_PASS);
		await importer.importFailures();
		const rest = handedIds();
		await importer.importFailures();

		expect(rest).toEqual(['run-100', 'run-101', 'run-102', 'run-103', 'run-104']);
		expect(ledger.reads).toEqual([REMINDERS, REMINDERS]);
	});

	it('reads the dead letters from the day before it started, and hands in each once, those of one instant included', async () => {
		letters.letters = [letter('letter-1', after(5)), letter('letter-2', after(5))];

		await importer.importFailures();
		const first = sink.drain();
		letters.letters = [...letters.letters, letter('letter-3', after(5)), letter('letter-4', after(9))];
		await importer.importFailures();

		expect(letters.asked).toEqual([new Date(START - DEAD_LETTER_LOOKBACK_MS), after(5)]);
		expect(first.map((draft) => draft.occurrence.id)).toEqual(['letter-1', 'letter-2']);
		expect(first[0].group.kind).toBe(AdminErrorKind.DELIVERY);
		expect(handedIds()).toEqual(['letter-3', 'letter-4']);
	});

	it('reads on past a full page of dead letters that all failed at one instant', async () => {
		letters.letters = Array.from({ length: DEAD_LETTERS_PER_PASS + 1 }, (_, index) =>
			letter(`letter-${String(index).padStart(3, '0')}`, after(5))
		);

		await importer.importFailures();
		expect(sink.drain()).toHaveLength(DEAD_LETTERS_PER_PASS);
		await importer.importFailures();

		expect(handedIds()).toEqual([`letter-${DEAD_LETTERS_PER_PASS}`]);
	});
});
