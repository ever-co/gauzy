import { And, FindOptionsWhere, LessThan, MoreThanOrEqual } from 'typeorm';
import { IJobDeadLetterFindInput } from '@gauzy/contracts';
import { toJobExecutionInstant } from '../job-execution/job-execution.filter';
import { JobDeadLetter } from './job-dead-letter.entity';

/**
 * Builds the `where` a read of the dead-letter store narrows by, from a caller's filter.
 *
 * A failure window is half open: `failedAfter` is included and `failedBefore` is not, so two windows that meet at one
 * instant never both answer the letter that failed at it. Both bounds are operators the platform's TypeORM-to-MikroORM
 * filter conversion translates (`$gte` and `$lt`, together `{ $gte, $lt }`); one it could not translate would be
 * refused there rather than read as no filter.
 *
 * The scope is not part of it: the store's own service adds the caller's tenant and organization, and
 * the installation operator's reads add none.
 *
 * @param filter The caller's narrowing.
 * @returns The conditions to merge into a read.
 */
export function jobDeadLetterWhere(filter: IJobDeadLetterFindInput = {}): FindOptionsWhere<JobDeadLetter> {
	const where: FindOptionsWhere<JobDeadLetter> = {};

	if (filter.queueName) {
		where.queueName = filter.queueName;
	}

	if (filter.jobName) {
		where.jobName = filter.jobName;
	}

	if (filter.status) {
		where.status = filter.status;
	}

	const after = toJobExecutionInstant(filter.failedAfter);
	const before = toJobExecutionInstant(filter.failedBefore);

	if (after && before) {
		where.failedAt = And(MoreThanOrEqual(after), LessThan(before));
	} else if (after) {
		where.failedAt = MoreThanOrEqual(after);
	} else if (before) {
		where.failedAt = LessThan(before);
	}

	return where;
}
