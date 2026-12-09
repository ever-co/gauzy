import { FindOperator } from 'typeorm';
import { JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { JOB_EXECUTION_EPOCH, jobExecutionWhere, toJobExecutionInstant } from './job-execution.filter';

const AFTER = new Date('2026-03-01T00:00:00.000Z');
const BEFORE = new Date('2026-03-02T00:00:00.000Z');

/** The operator and the values a window condition was built with. */
function windowOf(condition: unknown): { type: string; value: unknown } {
	const operator = condition as FindOperator<Date>;
	return { type: operator.type, value: operator.value };
}

describe('jobExecutionWhere', () => {
	it('narrows by job, name, status and trigger, and states no scope', () => {
		const where = jobExecutionWhere({
			jobId: 'invoice-reminders',
			jobName: 'Invoice reminders',
			status: JobExecutionStatus.FAILED,
			trigger: JobTrigger.MANUAL
		});

		expect(where).toEqual({
			jobId: 'invoice-reminders',
			jobName: 'Invoice reminders',
			status: JobExecutionStatus.FAILED,
			trigger: JobTrigger.MANUAL
		});
	});

	it('reads a window with operators both ORMs translate', () => {
		expect(windowOf(jobExecutionWhere({ startedAfter: AFTER, startedBefore: BEFORE }).startedAt)).toEqual({
			type: 'between',
			value: [AFTER, BEFORE]
		});
		expect(windowOf(jobExecutionWhere({ startedAfter: AFTER }).startedAt)).toEqual({
			type: 'moreThanOrEqual',
			value: AFTER
		});
		expect(windowOf(jobExecutionWhere({ startedBefore: BEFORE }).startedAt)).toEqual({
			type: 'between',
			value: [JOB_EXECUTION_EPOCH, BEFORE]
		});
	});

	it('leaves out a filter nobody stated, and an instant that is not one', () => {
		expect(jobExecutionWhere()).toEqual({});
		expect(jobExecutionWhere({ startedAfter: 'not a date' as unknown as Date })).toEqual({});
		expect(toJobExecutionInstant('2026-03-01T00:00:00.000Z')).toEqual(AFTER);
	});
});
