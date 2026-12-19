import { ForbiddenException } from '@nestjs/common';
import { DeleteResult, FindOperator, FindOptionsWhere, In, SaveOptions, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { FilterQuery } from '@mikro-orm/core';
import { SOFT_DELETABLE_FILTER } from 'mikro-orm-soft-delete';
import { ID, IPagination, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud/tenant-aware-crud.service';
import { IFindOneOptions, IPartialEntity } from '../core/crud/icrud.service';
import { ITryRequest } from '../core/crud/try-request';
import { CandidateInterview, TenantOrganizationBaseEntity } from '../core/entities/internal';
import { LegacyFindManyOptions, LegacyFindOneOptions, MultiORMEnum } from '../core/utils';
import { findTenantInterviewCriteria } from './interview-criteria.helper';

/** A row an interview is assessed against: a technology or a personal quality. */
export type InterviewCriterion = TenantOrganizationBaseEntity & { interviewId?: ID; interview?: unknown };

/** The find options a candidate's read keeps: its conditions, its order, its window and its soft-delete choice. */
const CANDIDATE_READ_OPTIONS = ['where', 'order', 'skip', 'take', 'withDeleted'] as const;

/**
 * The technologies and personal qualities of interviews, with a candidate kept to their own.
 *
 * The routes and GraphQL fields of both resources let three roles in: SUPER_ADMIN, ADMIN and CANDIDATE. They checked
 * no more than the role. A tenant admin keeps
 * the tenant-wide reach. A candidate now reaches only the rows of the interviews of their own candidate record:
 * - reads answer those rows alone, with no relations joined (a criterion's ratings and its interview's feedback are
 *   the panel's, not the candidate's), and a filter on a relation is dropped;
 * - a row of another interview, or of none, is answered as a row that does not exist;
 * - a write must name one of their interviews, and may not name the id of a row that is not theirs, nor carry ratings.
 *
 * Both services extend this class, so the REST routes, the GraphQL fields and the bulk commands share the one check.
 */
export abstract class CandidateInterviewCriteriaService<
	T extends InterviewCriterion
> extends TenantAwareCrudService<T> {
	/**
	 * Whether the caller holds the CANDIDATE role, whose reach is their own interviews' rows.
	 *
	 * The role the user holds for this request, as `RoleGuard` reads it, without narrowing it to an OAuth app's scopes:
	 * the scope decides whether a route is reached at all, and a candidate who reaches one stays a candidate.
	 */
	protected isCandidateCaller(): boolean {
		return RequestContext.currentRoleName() === RolesEnum.CANDIDATE;
	}

	/**
	 * The interviews of the caller's own candidate record, in the caller's tenant.
	 *
	 * Soft-deleted interviews and candidate records still count: whether a row is the candidate's does not change
	 * when either is retired, and the row's own soft delete still applies to the read.
	 *
	 * @returns The interview ids, or none when the caller has no user or tenant in context.
	 */
	protected async ownInterviewIds(): Promise<ID[]> {
		const userId = RequestContext.currentUserId();
		const tenantId = RequestContext.currentTenantId();
		if (!userId || !tenantId) {
			return [];
		}

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const interviews = await this.mikroOrmRepository
					.getEntityManager()
					.find(
						CandidateInterview,
						{ tenantId, candidate: { tenantId, userId } } as FilterQuery<CandidateInterview>,
						{ filters: { [SOFT_DELETABLE_FILTER]: false } }
					);
				return interviews.map(({ id }) => id);
			}
			case MultiORMEnum.TypeORM:
			default: {
				// `withDeleted()` comes before the join, which is when TypeORM adds the joined row's soft-delete check.
				const rows: { id: ID }[] = await this.typeOrmRepository.manager
					.createQueryBuilder(CandidateInterview, 'interview')
					.withDeleted()
					.select('interview.id', 'id')
					.innerJoin('interview.candidate', 'candidate')
					.where('interview.tenantId = :tenantId', { tenantId })
					.andWhere('candidate.tenantId = :tenantId', { tenantId })
					.andWhere('candidate.userId = :userId', { userId })
					.getRawMany();
				return rows.map(({ id }) => id);
			}
		}
	}

	/**
	 * The criteria of one interview of the caller's tenant; for a candidate, none unless the interview is theirs.
	 *
	 * @param interviewId The interview whose criteria are read.
	 */
	protected async findInterviewCriteria(interviewId: ID): Promise<T[]> {
		if (this.isCandidateCaller() && !(await this.ownInterviewIds()).includes(interviewId)) {
			return [];
		}
		const items = await findTenantInterviewCriteria<T>(
			this.ormType,
			this.typeOrmRepository,
			this.mikroOrmRepository,
			interviewId
		);
		return items.map((item) => this.serialize(item));
	}

	/*
	|--------------------------------------------------------------------------
	| Reads
	|--------------------------------------------------------------------------
	*/

	public async count(options?: LegacyFindManyOptions<T>): Promise<number> {
		return super.count(this.isCandidateCaller() ? await this.candidateRead(options) : options);
	}

	public async countBy(options?: FindOptionsWhere<T>): Promise<number> {
		return super.countBy(this.isCandidateCaller() ? await this.candidateWhere(options) : options);
	}

	public async findAll(filter?: LegacyFindManyOptions<T>): Promise<IPagination<T>> {
		return super.findAll(this.isCandidateCaller() ? await this.candidateRead(filter) : filter);
	}

	public async find(filter?: LegacyFindManyOptions<T>): Promise<T[]> {
		return super.find(this.isCandidateCaller() ? await this.candidateRead(filter) : filter);
	}

	public async paginate(filter?: LegacyFindManyOptions<T>): Promise<IPagination<T>> {
		return super.paginate(this.isCandidateCaller() ? await this.candidateRead(filter) : filter);
	}

	public async findOneByIdString(id: ID, options?: LegacyFindOneOptions<T>): Promise<T> {
		return super.findOneByIdString(id, this.isCandidateCaller() ? await this.candidateRead(options) : options);
	}

	public async findOneByOptions(options: LegacyFindOneOptions<T>): Promise<T> {
		return super.findOneByOptions(this.isCandidateCaller() ? await this.candidateRead(options) : options);
	}

	public async findOneByWhereOptions(options: FindOptionsWhere<T>): Promise<T> {
		return super.findOneByWhereOptions(this.isCandidateCaller() ? await this.candidateWhere(options) : options);
	}

	public async findOneOrFailByIdString(id: ID, options?: LegacyFindOneOptions<T>): Promise<ITryRequest<T>> {
		return super.findOneOrFailByIdString(
			id,
			this.isCandidateCaller() ? await this.candidateRead(options) : options
		);
	}

	public async findOneOrFailByOptions(options?: LegacyFindOneOptions<T>): Promise<ITryRequest<T>> {
		return super.findOneOrFailByOptions(this.isCandidateCaller() ? await this.candidateRead(options) : options);
	}

	public async findOneOrFailByWhereOptions(options: FindOptionsWhere<T>): Promise<ITryRequest<T>> {
		return super.findOneOrFailByWhereOptions(
			this.isCandidateCaller() ? await this.candidateWhere(options) : options
		);
	}

	/*
	|--------------------------------------------------------------------------
	| Writes
	|--------------------------------------------------------------------------
	*/

	public async create(entity: IPartialEntity<T>): Promise<T> {
		if (this.isCandidateCaller()) await this.assertCandidateWrites([entity]);
		return super.create(entity);
	}

	public async createMany(entities: IPartialEntity<T>[]): Promise<T[]> {
		if (this.isCandidateCaller()) await this.assertCandidateWrites(entities);
		return super.createMany(entities);
	}

	public async save(entity: IPartialEntity<T>): Promise<T> {
		if (this.isCandidateCaller()) await this.assertCandidateWrites([entity]);
		return super.save(entity);
	}

	public async saveMany(entities: IPartialEntity<T>[]): Promise<T[]> {
		if (this.isCandidateCaller()) await this.assertCandidateWrites(entities);
		return super.saveMany(entities);
	}

	public async update(
		id: string | FindOptionsWhere<T>,
		partialEntity: QueryDeepPartialEntity<T>
	): Promise<T | UpdateResult> {
		if (!this.isCandidateCaller()) {
			return super.update(id, partialEntity);
		}
		// The row must be one of theirs, and the patch may not move it to an interview that is not.
		const criteria =
			typeof id === 'string' ? (await this.findOneByIdString(id)).id : await this.candidateCriteria(id);
		assertNoRatings(partialEntity);
		await this.assertOwnInterviewReferences(partialEntity, false);
		return super.update(criteria, partialEntity);
	}

	public async delete(
		criteria: string | FindOptionsWhere<T>,
		options?: LegacyFindOneOptions<T>
	): Promise<DeleteResult> {
		if (!this.isCandidateCaller()) {
			return super.delete(criteria, options);
		}
		if (typeof criteria === 'string') {
			await this.findOneByIdString(criteria, options?.withDeleted ? { withDeleted: true } : undefined);
			return super.delete(criteria, options);
		}
		return super.delete(await this.candidateCriteria(criteria), options);
	}

	public async deleteMany(ids: ID[]): Promise<DeleteResult> {
		if (!this.isCandidateCaller() || !ids.length) {
			return super.deleteMany(ids);
		}
		// The rows named that are theirs; the others are answered as rows that do not exist.
		const own = await this.find({ where: { id: In(ids) } as FindOptionsWhere<T> });
		return super.deleteMany(own.map(({ id }) => id));
	}

	public async softDelete(
		criteria: string | number | FindOptionsWhere<T>,
		options?: LegacyFindOneOptions<T>
	): Promise<UpdateResult | T> {
		if (this.isCandidateCaller() && typeof criteria === 'object' && criteria !== null) {
			return super.softDelete(await this.candidateCriteria(criteria), options);
		}
		if (this.isCandidateCaller()) {
			await this.findOneByIdString(String(criteria));
		}
		return super.softDelete(criteria, options);
	}

	public async softRemove(id: ID, options?: IFindOneOptions<T>, saveOptions?: SaveOptions): Promise<T> {
		if (this.isCandidateCaller()) {
			await this.findOneByIdString(id);
		}
		return super.softRemove(id, options, saveOptions);
	}

	public async softRecover(id: ID, options?: IFindOneOptions<T>, saveOptions?: SaveOptions): Promise<T> {
		if (this.isCandidateCaller()) {
			await this.findOneByIdString(id, { withDeleted: true });
		}
		return super.softRecover(id, options, saveOptions);
	}

	/*
	|--------------------------------------------------------------------------
	| The candidate's scope
	|--------------------------------------------------------------------------
	*/

	/**
	 * A candidate's read: their own interviews' rows, with no relation joined.
	 *
	 * Only the conditions, the order, the window and the soft-delete choice are kept. A relation, a selection and a
	 * relation filter or order could reach the ratings and the feedback the panel wrote about those rows.
	 */
	private async candidateRead<O extends object>(options?: O): Promise<O> {
		const stated = (options ?? {}) as Record<string, unknown>;
		const read: Record<string, unknown> = {};
		for (const key of CANDIDATE_READ_OPTIONS) {
			if (stated[key] !== undefined) read[key] = stated[key];
		}
		read.where = await this.candidateWhere(stated.where as FindOptionsWhere<T> | FindOptionsWhere<T>[]);
		if (read.order && typeof read.order === 'object') {
			read.order = Object.fromEntries(
				Object.entries(read.order as Record<string, unknown>).filter(([, value]) => typeof value === 'string')
			);
		}
		return read as O;
	}

	/**
	 * A candidate's conditions: the caller's own column conditions, on the rows of their own interviews.
	 *
	 * A condition on a relation (a plain object) is dropped, which narrows nothing the scope does not already narrow:
	 * the rows are the candidate's in any case. A stated interview stays when it is theirs and matches nothing when it
	 * is not; a stated list of interviews keeps the ones that are theirs.
	 */
	private async candidateWhere<W>(where?: W): Promise<W> {
		const own = await this.ownInterviewIds();
		const scope = (conditions: unknown) => {
			const kept = Object.fromEntries(
				Object.entries((conditions ?? {}) as Record<string, unknown>).filter(([, value]) =>
					isColumnCondition(value)
				)
			);
			return { ...kept, interviewId: ownInterviewCondition(kept.interviewId, own) };
		};
		// An empty list of conditions is no condition at all to the base service: it gets the scope of none stated.
		if (Array.isArray(where) && where.length) {
			return where.map(scope) as W;
		}
		return scope(Array.isArray(where) ? undefined : where) as W;
	}

	/**
	 * A candidate's write criteria: every condition the caller stated, on the rows of their own interviews.
	 *
	 * Unlike a read, a write's conditions are never dropped, since dropping one would widen what is written; a
	 * condition on a relation is refused instead.
	 */
	private async candidateCriteria(criteria: FindOptionsWhere<T>): Promise<FindOptionsWhere<T>> {
		const stated = (criteria ?? {}) as Record<string, unknown>;
		if (!Object.values(stated).every(isColumnCondition)) {
			throw new ForbiddenException('A candidate may only write the criteria of their own interviews.');
		}
		const own = await this.ownInterviewIds();
		return { ...stated, interviewId: ownInterviewCondition(stated.interviewId, own) } as FindOptionsWhere<T>;
	}

	/**
	 * Refuses a candidate's write that names an interview other than their own, or a row that is not theirs.
	 *
	 * @param entities The rows to be written.
	 */
	private async assertCandidateWrites(entities: IPartialEntity<T>[]): Promise<void> {
		for (const entity of entities) {
			assertNoRatings(entity);
			await this.assertOwnInterviewReferences(entity, true);
		}
		// An id makes the write an upsert of that row, so it must already be theirs.
		const ids = entities
			.map((entity) => (entity as { id?: ID }).id)
			.filter((id) => id !== undefined && id !== null);
		if (ids.length) {
			const own = new Set(
				(await this.find({ where: { id: In(ids) } as FindOptionsWhere<T> })).map(({ id }) => id)
			);
			if (ids.some((id) => !own.has(id))) {
				throw new ForbiddenException('A candidate may only write the criteria of their own interviews.');
			}
		}
	}

	/**
	 * Refuses an interview reference that is not one of the candidate's interviews.
	 *
	 * @param entity The row or patch.
	 * @param required Whether the row must name an interview (a new row does; a patch need not move it).
	 */
	private async assertOwnInterviewReferences(entity: object, required: boolean): Promise<void> {
		const stated = entity as { interviewId?: unknown; interview?: unknown };
		const references: unknown[] = [];
		if ('interviewId' in stated) references.push(stated.interviewId);
		if ('interview' in stated) {
			references.push(
				stated.interview && typeof stated.interview === 'object'
					? (stated.interview as { id?: unknown }).id
					: stated.interview
			);
		}
		if (!references.length && !required) {
			return;
		}
		const own = await this.ownInterviewIds();
		if (!references.length || references.some((id) => typeof id !== 'string' || !own.includes(id))) {
			throw new ForbiddenException('A candidate may only write the criteria of their own interviews.');
		}
	}
}

/**
 * Refuses a candidate's write that carries ratings: a criterion's ratings are the panel's, and saving the row would
 * write the ratings it names through the relation's cascade, which no check here reaches.
 *
 * @param entity The row or patch.
 */
function assertNoRatings(entity: object): void {
	if ((entity as { criterionsRatings?: unknown }).criterionsRatings !== undefined) {
		throw new ForbiddenException('A candidate may not write the ratings of a criterion.');
	}
}

/** Whether a condition is on the row's own column (a value or an operator) rather than on a relation. */
function isColumnCondition(value: unknown): boolean {
	return (
		value === null ||
		['string', 'number', 'boolean'].includes(typeof value) ||
		value instanceof Date ||
		value instanceof FindOperator
	);
}

/**
 * The interview condition of a candidate's conditions.
 *
 * @param stated The interview condition the caller stated, if any.
 * @param own The candidate's own interviews.
 * @returns Their interviews when none is stated; the stated one when it is theirs; the ones of a stated list that are
 * theirs; otherwise a condition no row matches.
 */
function ownInterviewCondition(stated: unknown, own: ID[]): ID | FindOperator<ID> {
	if (stated === undefined) {
		return In(own);
	}
	if (typeof stated === 'string') {
		return own.includes(stated) ? stated : In([]);
	}
	if (stated instanceof FindOperator && stated.type === 'in' && Array.isArray(stated.value)) {
		return In((stated.value as ID[]).filter((id) => own.includes(id)));
	}
	return In([]);
}
