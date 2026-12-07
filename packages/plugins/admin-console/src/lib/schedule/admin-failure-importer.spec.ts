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
import { ErrorOccurrenceSink } from '../errors/error-occurrence.sink';
import { AdminJobLedgerService } from '../jobs/admin-job-ledger.service';
import { AdminFailureImporter, DEAD_LETTER_LOOKBACK_MS, DEAD_LETTERS_PER_PASS } from './admin-failure-importer';

const REMINDERS = 'invoice-reminders';
const ACME = '11111111-1111-4111-8111-111111111111';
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

/** The run ledger's latest attempts per job, newest first, as the ledger answers them. */
class LedgerReads {
	readonly attempts = new Map<string, IJobExecution[]>();
	readonly reads: string[] = [];
	failure: Error | null = null;

	async listRecentAttempts(jobId: string, limit: number): Promise<IJobExecution[]> {
		this.reads.push(jobId);
		if (this.failure) {
			throw this.failure;
		}
		return (this.attempts.get(jobId) ?? []).slice(0, limit);
	}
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
	let ledger: LedgerReads;
	let letters: LetterReads;
	let sink: ErrorOccurrenceSink;
	let importer: AdminFailureImporter;

	const handedIds = () => sink.drain().map((draft) => draft.occurrence.id);

	beforeEach(() => {
		jest.spyOn(Date, 'now').mockReturnValue(START);
		ledger = new LedgerReads();
		letters = new LetterReads();
		sink = new ErrorOccurrenceSink();
		importer = new AdminFailureImporter(
			ledger as unknown as AdminJobLedgerService,
			letters as unknown as AdminDeadLetterStoreService,
			sink
		);
	});

	afterEach(() => jest.restoreAllMocks());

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
