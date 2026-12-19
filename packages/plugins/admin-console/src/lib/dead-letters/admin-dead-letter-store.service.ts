import { Injectable } from '@nestjs/common';
import { FindOptionsOrder, FindOptionsWhere, In, MoreThanOrEqual, Not } from 'typeorm';
import { DeadLetterStatus, ID, IPagination } from '@gauzy/contracts';
import {
	CrudService,
	IJobDeadLetterDiscardRecord,
	IJobDeadLetterReplayRecord,
	JobDeadLetter,
	JobDeadLetterService,
	jobDeadLetterDiscarded,
	jobDeadLetterReplayed,
	jobDeadLetterWhere,
	MikroOrmJobDeadLetterRepository,
	TypeOrmJobDeadLetterRepository
} from '@gauzy/core';
import { oneRowWritten } from '../common/one-row-written';
import { IAdminDeadLettersFilter } from './admin-dead-letters.types';

const NEWEST_FAILURE_FIRST = { failedAt: 'DESC', id: 'ASC' } as FindOptionsOrder<JobDeadLetter>;
const OLDEST_FAILURE_FIRST = { failedAt: 'ASC', id: 'ASC' } as FindOptionsOrder<JobDeadLetter>;

/** A page size inside the store's own bounds. */
function pageSizeOf(limit?: number): number {
	const stated = Number.isFinite(limit) && limit > 0;
	if (!stated) {
		return JobDeadLetterService.DEFAULT_PAGE_SIZE;
	}
	return Math.min(Math.floor(limit), JobDeadLetterService.MAX_PAGE_SIZE);
}

function offsetOf(offset?: number): number {
	const stated = Number.isFinite(offset) && offset > 0;
	if (!stated) {
		return 0;
	}
	return Math.floor(offset);
}

/**
 * The operator's reads and writes of the dead-letter store.
 *
 * Across the installation, on purpose: the store's own service scopes every read to the caller's tenant, while the
 * queue consumer files each row under the tenant of the job's payload, so read through it a page of the operator
 * would hold only their own tenant's failures. These reads state no scope and serve only the installation routes,
 * which the operator guard keeps for the operator. They go through the store's repositories, as its module provides
 * them for such a read, and write the columns the store's own replay and discard write.
 *
 * A row leaves `NEW` once: each change below compares the status and sets it in one statement, so of two operators
 * who act on the same letter at once exactly one is answered true.
 */
@Injectable()
export class AdminDeadLetterStoreService extends CrudService<JobDeadLetter> {
	constructor(
		readonly typeOrmJobDeadLetterRepository: TypeOrmJobDeadLetterRepository,
		readonly mikroOrmJobDeadLetterRepository: MikroOrmJobDeadLetterRepository
	) {
		super(typeOrmJobDeadLetterRepository, mikroOrmJobDeadLetterRepository);
	}

	/**
	 * A page of the dead letters of every tenant, newest failure first.
	 *
	 * @param filter Optional narrowing by queue, job name, status and failure window.
	 * @returns The page and the total the filter selects.
	 */
	async listPage(filter: IAdminDeadLettersFilter = {}): Promise<IPagination<JobDeadLetter>> {
		const where = jobDeadLetterWhere(filter);
		const items = await this.find({
			where,
			order: NEWEST_FAILURE_FIRST,
			take: pageSizeOf(filter.limit),
			skip: offsetOf(filter.offset)
		});
		const total = await this.count({ where });
		return { items, total };
	}

	/**
	 * The dead letters of every tenant whose job failed at or after the instant, oldest failure first, whatever an
	 * operator did with them since. Every status is stated, so the read goes through the status and failure index.
	 *
	 * @param since The earliest failure read.
	 * @param limit How many letters to read.
	 * @param passedIds Letters to leave out: those already read, so that a page of letters that all failed at one
	 * instant is followed by the next ones.
	 */
	async listFailedSince(since: Date, limit: number, passedIds: ID[] = []): Promise<JobDeadLetter[]> {
		const where: FindOptionsWhere<JobDeadLetter> = {
			status: In(Object.values(DeadLetterStatus)),
			failedAt: MoreThanOrEqual(since)
		};
		if (passedIds.length > 0) {
			where.id = Not(In(passedIds));
		}
		return this.find({ where, order: OLDEST_FAILURE_FIRST, take: limit });
	}

	/** The dead letters the ids name; an id no row has is absent. */
	async findByIds(ids: ID[]): Promise<JobDeadLetter[]> {
		if (ids.length === 0) {
			return [];
		}
		return this.find({ where: { id: In(ids) } });
	}

	/**
	 * Marks a `NEW` letter replayed, once its job is on the queue.
	 *
	 * @param deadLetter The row as it was read.
	 * @param replay When, who, and the job the replay enqueued.
	 * @returns True when this call moved the row out of `NEW`; false when it had already left it.
	 */
	async markReplayed(deadLetter: JobDeadLetter, replay: IJobDeadLetterReplayRecord): Promise<boolean> {
		const result = await this.update(
			{ id: deadLetter.id, status: DeadLetterStatus.NEW },
			jobDeadLetterReplayed(deadLetter, replay)
		);
		return oneRowWritten(result);
	}

	/**
	 * Marks a `NEW` letter discarded, with the reason and who decided.
	 *
	 * @param deadLetter The row as it was read.
	 * @param discard When, why, and who decided.
	 * @returns True when this call moved the row out of `NEW`; false when it had already left it.
	 */
	async markDiscarded(deadLetter: JobDeadLetter, discard: IJobDeadLetterDiscardRecord): Promise<boolean> {
		const result = await this.update(
			{ id: deadLetter.id, status: DeadLetterStatus.NEW },
			jobDeadLetterDiscarded(deadLetter, discard)
		);
		return oneRowWritten(result);
	}
}
