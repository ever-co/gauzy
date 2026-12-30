import { DeleteResult, EntityManager, FindOptionsWhere, SaveOptions, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID } from '@gauzy/contracts';
import {
	assertGraphNotForeign,
	assertPlainReferencesNotForeign,
	BaseEntity,
	CrudService,
	ITryRequest,
	RequestContext
} from '@gauzy/core';
import { PROMOTION_REFERENCES } from '../promotion.references';

/**
 * The find options a read by identifier accepts, as the base class declares them.
 *
 * Named through the base's own signature rather than imported, because the kernel does not export the
 * union from its barrel, and a restated shape would drift from the one `CrudService` actually takes.
 */
type FindOneOptionsOf<T extends BaseEntity> = Parameters<CrudService<T>['findOneByIdString']>[1];

/**
 * A CRUD service whose writes are scoped to the caller's tenant.
 *
 * **Why this exists.** The services of this package extend `CrudService` rather than
 * `TenantAwareCrudService`, because their reads are already scoped by hand — every one of them builds
 * its `where` from a `scope` getter — and the base class's extra machinery was not wanted. What that
 * left behind is the half nobody scoped: `update` and `delete` are *inherited*, they take a bare
 * identifier, and `CrudService` issues `repository.update(id, ...)` and `repository.delete(id)` with
 * no predicate beyond it. A route reached with another tenant's identifier passed its permission check
 * — the permission is evaluated against the caller's own role and never against the row — and the
 * statement landed on the foreign row. The post-write read that follows is scoped, so the caller saw a
 * 404 *after* the write had already happened; a `DELETE` had no read at all and simply destroyed the
 * row.
 *
 * Every write therefore carries the scope in its own criteria, and a write that names a row outside
 * the caller's scope is refused as a miss before any statement runs. That is the same shape
 * `TenantAwareCrudService` has, stated here so these services keep their own scoped reads.
 *
 * **A criterion that names a `version` is a precondition rather than a locator**, so the pre-read is
 * skipped for it — a conditional write's whole point is that the comparison and the statement are one,
 * and reading first would answer "not found" for a row that exists and has merely moved on. The scope
 * still travels into the statement, which is what makes the write safe.
 *
 * **The withdraw/restore pair and the reads by identifier are scoped too.** `softRemove` and
 * `softRecover` are inherited as well, and `CrudService` resolves the row they act on through
 * `findOneByIdString` — a read by identifier alone, on both ORM branches. The inherited
 * `DELETE /:id/soft` and `PUT /:id/recover` routes and the `softDelete<Resource>` / `recover<Resource>`
 * mutations all reach them, so a caller holding a delete grant in one tenant withdrew or restored
 * another tenant's promotion, coupon or gift card by naming its id, and was answered with the foreign
 * row. Those reads now carry the caller's tenant **and** organization — the same `{ tenantId,
 * organizationId }` every hand-written read of these services is narrowed by — so the row is resolved
 * inside the caller's scope before either ORM touches it, and a row outside it is the platform's 404.
 *
 * **What a row points at is held to the tenant too.** `create` and `update` refuse a payload whose relations or plain
 * ids (`promotion.references.ts`) name a row of another tenant, as `TenantAwareCrudService` does for the relations.
 */
export abstract class TenantScopedCrudService<T extends BaseEntity> extends CrudService<T> {
	/**
	 * The tenant and organization of the caller.
	 *
	 * Overridden by the services that already declare one of their own; the shape is identical, and
	 * this is the fallback for those that do not.
	 */
	protected get scope(): { tenantId: ID; organizationId: ID } {
		return {
			tenantId: RequestContext.currentTenantId(),
			organizationId: RequestContext.currentOrganizationId()
		};
	}

	/**
	 * The tenant a *statement* is predicated on.
	 *
	 * That is the boundary `TenantAwareCrudService` predicates every one of its writes on. The organization is
	 * added by {@link readScope}, which {@link update}, {@link delete} and {@link softDelete} merge in beside it.
	 *
	 * Only the conditions that are present: a write made with no caller in context — a seeder, a job,
	 * a migration — has no tenant to be scoped by, and predicating its statement on an absent one
	 * would match nothing rather than matching its own rows.
	 *
	 * @returns The conditions a write is predicated on, beyond the row's identity.
	 */
	protected get writeScope(): Record<string, unknown> {
		const tenantId = RequestContext.currentTenantId();

		return tenantId ? { tenantId } : {};
	}

	/**
	 * The scope a *read by identifier* is narrowed to.
	 *
	 * The tenant and the organization — the whole of {@link scope}, which is what every hand-written read
	 * of these services already states. The organization belongs here: this is
	 * the read that answers "is this row the caller's". A read that left it out would let a withdrawal reach
	 * a sibling organization's row that no other read of these services would show the caller.
	 *
	 * Only the conditions that are present, for the reason `writeScope` states: a read made with no caller
	 * in context has nothing to be narrowed by, and a condition on an absent value would match nothing on
	 * one ORM and everything on the other rather than meaning the same thing on both.
	 *
	 * @returns The conditions a read by identifier is predicated on, beyond the identifier.
	 */
	protected get readScope(): Record<string, unknown> {
		const { tenantId, organizationId } = this.scope;

		return {
			...(tenantId ? { tenantId } : {}),
			...(organizationId ? { organizationId } : {})
		};
	}

	/**
	 * Reads a row of the caller's own tenant and organization by its identifier.
	 *
	 * The base read matches the identifier alone, on both ORM branches; this is the one every inherited
	 * read by identifier goes through — `softRemove` and `softRecover` among them — so narrowing it here is
	 * what narrows them.
	 *
	 * @param id The row's identifier.
	 * @param options The find options the caller stated, if any.
	 * @returns The row.
	 * @throws NotFoundException when no row of the caller's scope carries the identifier.
	 */
	public async findOneByIdString(id: ID, options?: FindOneOptionsOf<T>): Promise<T> {
		return super.findOneByIdString(id, this.scopedFindOptions(options));
	}

	/**
	 * The fail-soft read by identifier, narrowed as {@link findOneByIdString} is.
	 *
	 * @param id The row's identifier.
	 * @param options The find options the caller stated, if any.
	 * @returns `success: false` when no row of the caller's scope carries the identifier.
	 */
	public async findOneOrFailByIdString(id: string, options?: FindOneOptionsOf<T>): Promise<ITryRequest<T>> {
		return super.findOneOrFailByIdString(id, this.scopedFindOptions(options));
	}

	/**
	 * Withdraws a row of the caller's own tenant and organization, recoverably.
	 *
	 * The scope is handed to the base as find options rather than checked beside it, because the base uses
	 * those options twice on the MikroORM branch — for the existence check and for the lookup of the entity
	 * it then removes — so both reads are narrowed, not only the first.
	 *
	 * @param id The row's identifier.
	 * @param options The find options the caller stated; the inherited route hands over an empty array.
	 * @param saveOptions The save options, on the TypeORM branch.
	 * @returns The withdrawn row.
	 * @throws NotFoundException when no row of the caller's scope carries the identifier.
	 */
	public async softRemove(id: ID, options?: FindOneOptionsOf<T>, saveOptions?: SaveOptions): Promise<T> {
		return super.softRemove(id, this.scopedFindOptions(options), saveOptions);
	}

	/**
	 * Restores a withdrawn row of the caller's own tenant and organization.
	 *
	 * The base adds the `withDeleted` visibility the row needs; the scope travels beside it, into the same
	 * two reads {@link softRemove} describes.
	 *
	 * @param id The row's identifier.
	 * @param options The find options the caller stated; the inherited route hands over an empty array.
	 * @param saveOptions The save options, on the TypeORM branch.
	 * @returns The restored row.
	 * @throws NotFoundException when no row of the caller's scope carries the identifier.
	 */
	public async softRecover(id: ID, options?: FindOneOptionsOf<T>, saveOptions?: SaveOptions): Promise<T> {
		return super.softRecover(id, this.scopedFindOptions(options), saveOptions);
	}

	/*
	 * The list reads (SEC-D-01). None of this package's controllers declares its own `GET ''`, `GET /pagination` or
	 * `GET /count`, so the inherited handlers reach these — and they were not narrowed: the 27 list routes of the
	 * plugin answered every tenant's gift-card codes and balances, coupons and promotion usages, and
	 * `/pagination?where[code]=…` and `/count` were cross-tenant oracles. Each is narrowed to the caller's tenant and
	 * organization ({@link readScope}, spread last, so a stated `where` cannot widen it), as the reads by
	 * identifier above and the GraphQL lists already are. The single-row reads by options are left as they are:
	 * `update`, `delete` and `softDelete` predicate theirs on the tenant and the organization (see {@link update}
	 * and {@link delete}).
	 */

	/** `GET ''`: the caller's rows. */
	public async findAll(options?: Parameters<CrudService<T>['findAll']>[0]): ReturnType<CrudService<T>['findAll']> {
		return super.findAll(this.scopedFindOptions(options) as never);
	}

	/** The caller's rows, unpaginated. */
	public async find(options?: Parameters<CrudService<T>['find']>[0]): ReturnType<CrudService<T>['find']> {
		return super.find(this.scopedFindOptions(options) as never);
	}

	/** `GET /pagination`: a page of the caller's rows. */
	public async paginate(options?: Parameters<CrudService<T>['paginate']>[0]): ReturnType<CrudService<T>['paginate']> {
		return super.paginate(this.scopedFindOptions(options) as never);
	}

	/** How many of the caller's rows the options match. */
	public async count(options?: Parameters<CrudService<T>['count']>[0]): ReturnType<CrudService<T>['count']> {
		return super.count(this.scopedFindOptions(options) as never);
	}

	/** `GET /count`: how many of the caller's rows the conditions match. */
	public async countBy(where?: Parameters<CrudService<T>['countBy']>[0]): ReturnType<CrudService<T>['countBy']> {
		const stated = where && typeof where === 'object' && !Array.isArray(where) ? where : {};

		return super.countBy({ ...stated, ...this.readScope } as never);
	}

	/**
	 * Creates a row that points only at rows the caller's tenant may use.
	 *
	 * @param entity The row to create.
	 * @param options The create and assign options of the MikroORM branch.
	 * @returns The created row.
	 * @throws ForbiddenException when the payload names a row of another tenant.
	 */
	public async create(...[entity, ...options]: Parameters<CrudService<T>['create']>): Promise<T> {
		await this.assertReferencesNotForeign(entity);

		return super.create(entity, ...options);
	}

	/**
	 * Writes the fields a caller changed onto a row of the caller's own tenant and organization.
	 *
	 * **The organization is part of the scope, as for {@link delete}.** The pre-read and the statement carried the
	 * tenant alone, so `PUT /coupons/:id`, `/gift-cards/:id`, `/promotion-usages/:id` (and every other update of
	 * this package) wrote a sibling organization's row of the caller's tenant — a coupon's discount, a gift card's
	 * PIN or customer — and the scoped read-back that followed answered 404 only after the write had landed. Both
	 * now carry {@link readScope}: a row outside the caller's organization is the platform's 404 and nothing is
	 * written. With no organization in context (a job, a tenant-level caller) the write is narrowed by what is
	 * present, as every read of this package is.
	 *
	 * @param id The row's identifier, or the conditions it must satisfy.
	 * @param partialEntity The columns to write.
	 * @returns The update result, or the updated row, whichever the ORM answers.
	 * @throws NotFoundException when no row of the caller's scope matches.
	 * @throws ForbiddenException when the payload names a row of another tenant.
	 */
	public async update(
		id: string | number | FindOptionsWhere<T>,
		partialEntity: QueryDeepPartialEntity<T>
	): Promise<UpdateResult | T> {
		const criteria = this.criteriaOf(id);
		const scoped = { ...criteria, ...this.writeScope, ...this.readScope } as FindOptionsWhere<T>;

		if (!('version' in criteria)) {
			await this.findOneByWhereOptions(scoped);
		}

		// The criteria keep the statement on the caller's rows; the payload must not move them out. A row of this
		// package is the caller's tenant's AND organization's (every read is narrowed by both), so neither is ever
		// written from a payload: a `PUT` carrying another tenant's ids re-homed the caller's own row (SEC-A-03).
		const { tenantId, tenant, organizationId, organization, ...patch } = (partialEntity ?? {}) as Record<string, unknown>;
		void tenantId;
		void tenant;
		void organizationId;
		void organization;

		if (Object.keys(patch).length === 0) {
			// Nothing left to write; an empty `SET` is not a statement either ORM accepts.
			return { generatedMaps: [], raw: [], affected: 0 } as UpdateResult;
		}

		await this.assertReferencesNotForeign(patch);

		return super.update(scoped, patch as QueryDeepPartialEntity<T>);
	}

	/**
	 * Refuses values that point at a row of another tenant, through a relation or a plain id. Rows of no tenant stay
	 * linkable, and a call with no tenant in context is not checked. Read on the TypeORM manager, which maps every
	 * table under either ORM.
	 *
	 * @param values The row, or the change to one, about to be written.
	 * @param manager The transaction the write belongs to, when there is one.
	 * @throws ForbiddenException when a named row belongs to another tenant.
	 */
	protected async assertReferencesNotForeign(
		values: object,
		manager: EntityManager = this.typeOrmRepository.manager
	): Promise<void> {
		const tenantId = RequestContext.currentTenantId();

		await assertGraphNotForeign(manager, this.typeOrmRepository.metadata, [values], tenantId);
		await assertPlainReferencesNotForeign(manager, values, PROMOTION_REFERENCES, tenantId);
	}

	/**
	 * Deletes a row of the caller's own tenant and organization.
	 *
	 * **The organization is part of the scope here (review R2-G26).** The tenant alone was the boundary, so
	 * `DELETE /promotions/:id`, `/coupons/:id`, `/campaigns/:id` (and every other inherited
	 * hard delete of this package) destroyed a row of a sibling organization of the caller's tenant — a row no read
	 * of these services shows the caller, and one the GraphQL `delete<Resource>` fields refuse, because they read the
	 * row through the scoped finder first. A delete has no read-back that could answer the mismatch, and nothing to
	 * undo once it ran, so the pre-read and the statement both carry {@link readScope}: a row outside the caller's
	 * organization is the platform's 404 and nothing is written. A delete with no organization in context (a job, a
	 * tenant-level caller) is narrowed by what is present, as every read of this package is.
	 *
	 * @param criteria The row's identifier, or the conditions it must satisfy.
	 * @returns The deletion result.
	 * @throws NotFoundException when no row of the caller's scope matches.
	 */
	public async delete(criteria: string | number | FindOptionsWhere<T>): Promise<DeleteResult> {
		const scoped = { ...this.criteriaOf(criteria), ...this.writeScope, ...this.readScope } as FindOptionsWhere<T>;

		await this.findOneByWhereOptions(scoped);

		return super.delete(scoped);
	}

	/**
	 * Soft-deletes a row of the caller's own tenant and organization, for the reason {@link delete} states: the
	 * recoverable withdrawal (`softRemove`) is already narrowed to both, and this sibling must not reach further.
	 *
	 * @param criteria The row's identifier, or the conditions it must satisfy.
	 * @returns The update result, or the row, whichever the ORM answers.
	 * @throws NotFoundException when no row of the caller's scope matches.
	 */
	public async softDelete(criteria: string | number | FindOptionsWhere<T>): Promise<UpdateResult | T> {
		const scoped = { ...this.criteriaOf(criteria), ...this.writeScope, ...this.readScope } as FindOptionsWhere<T>;

		await this.findOneByWhereOptions(scoped);

		return super.softDelete(scoped);
	}

	/**
	 * @param criteria What a caller addressed the row by.
	 * @returns The same thing as a conditions object, so the scope can be merged into it.
	 */
	private criteriaOf(criteria: unknown): FindOptionsWhere<T> {
		if (typeof criteria === 'string' || typeof criteria === 'number') {
			return { id: criteria } as FindOptionsWhere<T>;
		}

		return (criteria ?? {}) as FindOptionsWhere<T>;
	}

	/**
	 * The find options a caller stated, with {@link readScope} merged into their `where`.
	 *
	 * The scope is spread last, so a `where` that named another tenant or organization is narrowed back to
	 * the caller's rather than widening the read. A `where` stated as a list of alternatives has the scope
	 * merged into every one of them, since any alternative left without it would be the unscoped read
	 * again. Anything that is not an options object — the inherited `DELETE /:id/soft` and
	 * `PUT /:id/recover` routes hand over their rest parameter, an array — is read as "no options", which
	 * is how the base reads it too.
	 *
	 * @param options What the caller handed over as find options.
	 * @returns The same options, narrowed to the caller's scope; unchanged when there is no scope.
	 */
	private scopedFindOptions(options: unknown): FindOneOptionsOf<T> {
		const stated =
			options && typeof options === 'object' && !Array.isArray(options)
				? (options as Record<string, any>)
				: undefined;
		const scope = this.readScope;

		if (Object.keys(scope).length === 0) {
			return stated as FindOneOptionsOf<T>;
		}

		const where = stated?.where;

		return {
			...(stated ?? {}),
			where: Array.isArray(where)
				? where.map((alternative: Record<string, unknown>) => ({ ...alternative, ...scope }))
				: { ...(where ?? {}), ...scope }
		} as FindOneOptionsOf<T>;
	}
}
