import { FindOperator } from 'typeorm';
import { DeadLetterStatus } from '@gauzy/contracts';
import { processFindOperator } from '../core/utils';
import { jobDeadLetterWhere } from './job-dead-letter.filter';

const AFTER = new Date('2026-03-01T00:00:00.000Z');
const BEFORE = new Date('2026-03-02T00:00:00.000Z');

/** The condition a window was built with, as MikroORM is handed it by the platform's conversion. */
function onMikroOrm(condition: unknown): unknown {
	return processFindOperator(condition as FindOperator<Date>);
}

describe('jobDeadLetterWhere', () => {
	it('narrows by queue, job name and status, and states no scope', () => {
		const where = jobDeadLetterWhere({
			queueName: 'inbox-delivery',
			jobName: 'inbox.deliver',
			status: DeadLetterStatus.NEW
		});

		expect(where).toEqual({ queueName: 'inbox-delivery', jobName: 'inbox.deliver', status: DeadLetterStatus.NEW });
	});

	it('reads a failure window from its start, included, to its end, left out, on both ORMs', () => {
		expect(onMikroOrm(jobDeadLetterWhere({ failedAfter: AFTER, failedBefore: BEFORE }).failedAt)).toEqual({
			$gte: AFTER,
			$lt: BEFORE
		});
		expect(onMikroOrm(jobDeadLetterWhere({ failedAfter: AFTER }).failedAt)).toEqual({ $gte: AFTER });
		expect(onMikroOrm(jobDeadLetterWhere({ failedBefore: BEFORE }).failedAt)).toEqual({ $lt: BEFORE });
		expect((jobDeadLetterWhere({ failedBefore: BEFORE }).failedAt as FindOperator<Date>).type).toBe('lessThan');
	});

	it('leaves out a filter nobody stated, and an instant that is not one', () => {
		expect(jobDeadLetterWhere()).toEqual({});
		expect(jobDeadLetterWhere({ failedAfter: 'not a date' as unknown as Date })).toEqual({});
	});
});
