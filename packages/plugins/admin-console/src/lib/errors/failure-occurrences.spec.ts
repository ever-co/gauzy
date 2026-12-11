/**
 * Failed runs and dead letters as error occurrences: grouped by job or queue and error, written under the id of the
 * row they record, with the row's tenant and organization, and without a secret of the stored error or anything of a
 * letter's payload.
 *
 * `@gauzy/core` is the request log's redaction and the database error rules the scrubber reads by: its barrel boots
 * the whole application.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/logger/http-request-logger/redact-request-url'),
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
import { deadLetterDraftOf, failedRunDraftOf } from './failure-occurrences';

const ACME = '11111111-1111-4111-8111-111111111111';
const ACME_ORGANIZATION = '22222222-2222-4222-8222-222222222222';
const RUN = '33333333-3333-4333-8333-333333333333';
const OTHER_RUN = '44444444-4444-4444-8444-444444444444';
const LETTER = '55555555-5555-4555-8555-555555555555';
/** Built at run time, so no source line holds a literal shaped like a provider key. */
const API_KEY = ['sk', 'live', '4f9a8b7c6d5e4f3a2b1c0d9e'].join('_');

function failedRun(facts: Partial<IJobExecution> = {}): IJobExecution {
	return {
		id: RUN,
		tenantId: ACME,
		organizationId: ACME_ORGANIZATION,
		jobId: 'invoice-reminders',
		jobName: 'Invoice reminders',
		trigger: JobTrigger.SCHEDULED,
		status: JobExecutionStatus.FAILED,
		attemptCount: 1,
		startedAt: new Date('2026-12-07T03:00:00.000Z'),
		finishedAt: new Date('2026-12-07T03:00:30.000Z'),
		lastError: [
			`Error: SMTP refused api_key=${API_KEY} for marie@example.com`,
			'    at Mailer.send (/app/dist/mailer.js:12:9)'
		].join('\n'),
		...facts
	};
}

function deadLetter(facts: Partial<IJobDeadLetter> = {}): IJobDeadLetter {
	return {
		id: LETTER,
		tenantId: ACME,
		organizationId: ACME_ORGANIZATION,
		queueName: 'notifications',
		jobId: '42',
		jobName: 'send-email',
		payload: { to: 'marie@example.com', token: API_KEY },
		status: DeadLetterStatus.NEW,
		attemptCount: 5,
		failedAt: new Date('2026-12-07T04:00:00.000Z'),
		lastError: 'Error: connect ETIMEDOUT 10.0.0.12:587',
		...facts
	};
}

describe('failedRunDraftOf', () => {
	it('records the run under its own id, in the group of its job and error, for its tenant and organization', () => {
		const draft = failedRunDraftOf(failedRun(), '98.4.0');

		expect(draft.group).toEqual(
			expect.objectContaining({ kind: AdminErrorKind.JOB, errorType: 'Error', routeOrJob: 'invoice-reminders' })
		);
		expect(draft.occurrence).toEqual(
			expect.objectContaining({
				id: RUN,
				occurredAt: new Date('2026-12-07T03:00:30.000Z'),
				tenantId: ACME,
				organizationId: ACME_ORGANIZATION,
				userId: null,
				httpStatus: null,
				jobExecutionId: RUN,
				deadLetterId: null,
				release: '98.4.0'
			})
		);
		expect(draft.occurrence.stack).toMatch(/^Error: SMTP refused .*\n {4}at Mailer\.send \(/);
	});

	it('keeps no secret the stored error held', () => {
		const kept = JSON.stringify(failedRunDraftOf(failedRun(), null));

		expect(kept).not.toContain(API_KEY);
		expect(kept).not.toContain('marie@example.com');
	});

	it('puts two runs of a job that failed alike in one group, and the runs of two jobs apart', () => {
		const first = failedRunDraftOf(failedRun(), null);
		const second = failedRunDraftOf(failedRun({ id: OTHER_RUN }), null);
		const otherJob = failedRunDraftOf(failedRun({ jobId: 'subscription-billing' }), null);

		expect(second.group.fingerprint).toBe(first.group.fingerprint);
		expect(otherJob.group.fingerprint).not.toBe(first.group.fingerprint);
	});

	it('dates a run that recorded no end by its start, and records a run without an error by its type alone', () => {
		const draft = failedRunDraftOf(failedRun({ finishedAt: undefined, lastError: undefined }), null);

		expect(draft.occurrence.occurredAt).toEqual(new Date('2026-12-07T03:00:00.000Z'));
		expect(draft.group.errorType).toBe('Error');
	});
});

describe('deadLetterDraftOf', () => {
	it('records the letter under its own id, in the group of its queue, job and error, for its tenant', () => {
		const draft = deadLetterDraftOf(deadLetter(), '98.4.0');

		expect(draft.group).toEqual(
			expect.objectContaining({ kind: AdminErrorKind.DELIVERY, routeOrJob: 'notifications/send-email' })
		);
		expect(draft.occurrence).toEqual(
			expect.objectContaining({
				id: LETTER,
				occurredAt: new Date('2026-12-07T04:00:00.000Z'),
				tenantId: ACME,
				organizationId: ACME_ORGANIZATION,
				jobExecutionId: null,
				deadLetterId: LETTER
			})
		);
	});

	it('keeps nothing of the payload', () => {
		const kept = JSON.stringify(deadLetterDraftOf(deadLetter(), null));

		expect(kept).not.toContain('marie@example.com');
		expect(kept).not.toContain(API_KEY);
	});
});
