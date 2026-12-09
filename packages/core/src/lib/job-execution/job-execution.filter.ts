import { Between, FindOptionsWhere, MoreThanOrEqual } from 'typeorm';
import { IJobExecutionFindInput } from '@gauzy/contracts';
import { JobExecution } from './job-execution.entity';

/** The oldest instant the retention window can start from, so a range is always expressible. */
export const JOB_EXECUTION_EPOCH = new Date(0);

/**
 * A stated instant, or undefined when the caller stated none.
 *
 * @param value The stated instant.
 * @returns The instant, or undefined.
 */
export function toJobExecutionInstant(value?: Date | string): Date | undefined {
	if (value === undefined || value === null) {
		return undefined;
	}

	const instant = value instanceof Date ? value : new Date(value);

	return Number.isNaN(instant.getTime()) ? undefined : instant;
}

/**
 * Builds the `where` a read narrows by, from a caller's filter.
 *
 * A window is expressed with `Between` and `MoreThanOrEqual` rather than with `LessThan`, and that
 * is not a style choice: the platform's TypeORM-to-MikroORM filter conversion understands a defined
 * set of operators, and `lessThan` is not one of them — it degrades to *no filter* with a warning,
 * which would turn "what failed in the last hour" into "everything that ever failed" on an
 * installation running the other mapper. Every operator used here is one both mappers honour.
 *
 * The scope is not part of it: the ledger's own service adds the caller's tenant and organization, and
 * the installation operator's reads add none.
 *
 * @param filter The caller's narrowing.
 * @returns The conditions to merge into a read.
 */
export function jobExecutionWhere(filter: IJobExecutionFindInput = {}): FindOptionsWhere<JobExecution> {
	const where: FindOptionsWhere<JobExecution> = {};

	if (filter.jobId) {
		where.jobId = filter.jobId;
	}

	if (filter.jobName) {
		where.jobName = filter.jobName;
	}

	if (filter.status) {
		where.status = filter.status;
	}

	if (filter.trigger) {
		where.trigger = filter.trigger;
	}

	const after = toJobExecutionInstant(filter.startedAfter);
	const before = toJobExecutionInstant(filter.startedBefore);

	if (after && before) {
		where.startedAt = Between(after, before);
	} else if (after) {
		where.startedAt = MoreThanOrEqual(after);
	} else if (before) {
		where.startedAt = Between(JOB_EXECUTION_EPOCH, before);
	}

	return where;
}
