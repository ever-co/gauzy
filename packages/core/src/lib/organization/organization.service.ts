import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DeleteResult, FindOptionsWhere } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { isForeignKeyViolation } from './../core/errors';
import { sanitizeRichHtml } from './../core/html-sanitizer';
import { LegacyFindOneOptions } from './../core/utils';
import { Organization } from './organization.entity';
import {
	ORGANIZATION_CHANGE_GUARDS,
	OrganizationChangeGuards,
	OrganizationDeletionKind,
	refuseOrganizationDeletion
} from './organization-change-guards';
import { countOrganizationContents, IOrganizationCounts } from './organization-counts';
import {
	hideOrganization,
	ORGANIZATION_DELETE_REFUSED,
	ORGANIZATION_DELETE_REFUSED_MESSAGE,
	restoreOrganization
} from './organization-deletion';
import { TypeOrmOrganizationRepository } from './repository/type-orm-organization.repository';
import { MikroOrmOrganizationRepository } from './repository/mikro-orm-organization.repository';

/**
 * Whether a text is an id in one of the forms PostgreSQL's `uuid` type reads as the same id: with all, some or no
 * hyphens, in either case, optionally in braces.
 */
function couldNameAnOrganization(id: string): boolean {
	const unbraced = id.replace(/^{(.*)}$/, '$1');
	// 32 hex digits, with at most one hyphen after any group of four: the forms PostgreSQL's uuid input accepts.
	return /^(?:[0-9a-f]{4}-?){7}[0-9a-f]{4}$/i.test(unbraced);
}

@Injectable()
export class OrganizationService extends TenantAwareCrudService<Organization> {
	constructor(
		readonly typeOrmOrganizationRepository: TypeOrmOrganizationRepository,
		readonly mikroOrmOrganizationRepository: MikroOrmOrganizationRepository,
		@Optional()
		@Inject(ORGANIZATION_CHANGE_GUARDS)
		private readonly changeGuards?: OrganizationChangeGuards
	) {
		super(typeOrmOrganizationRepository, mikroOrmOrganizationRepository);
	}

	/**
	 * Creates (or, via the organization update command handler, upserts) an organization,
	 * sanitizing the rich-text `overview` HTML through the shared server-side allowlist before
	 * persisting. `Organization.overview` is rendered with raw `[innerHTML]` on the PUBLIC
	 * organization page, so every write path must be sanitized (see `sanitizeRichHtml`).
	 *
	 * @param entity - The organization data to persist.
	 * @returns The persisted organization.
	 */
	public async create(entity: IPartialEntity<Organization>): Promise<Organization> {
		const input = entity as { overview?: string };
		if (typeof input.overview === 'string') {
			input.overview = sanitizeRichHtml(input.overview);
		}
		return await super.create(entity);
	}

	/**
	 * Soft deletes an organization of the caller's tenant, and with it what a person meets it through: its teams
	 * leave sign-in, the workspace pick and every team list, its members' last and default organization move to
	 * another of theirs (or to none), its invitations can no longer be accepted, and a token that names it is refused
	 * at its next call. Its projects, time and invoices stay untouched; {@link softRecover} brings everything back
	 * (see `organization-deletion.ts`).
	 *
	 * One transaction, through the TypeORM data source under either ORM: both read the same tables.
	 *
	 * @param id - The organization.
	 * @returns The organization, with its `deletedAt`.
	 * @throws NotFoundException when the tenant has no such live organization.
	 * @throws UnprocessableEntityException (`ORGANIZATION_CHANGE_REFUSED`) when a bound change guard refuses it.
	 * @throws ConflictException (`ORGANIZATION_LAST_OF_WORKSPACE`) when it is the workspace's last organization.
	 */
	public async softRemove(id: ID): Promise<Organization> {
		const organization = await this.findOneByIdString(id);
		await refuseOrganizationDeletion(this.changeGuards, async () => [organization], OrganizationDeletionKind.SOFT);
		const deletedAt = new Date();

		await this.typeOrmRepository.manager.transaction((manager) =>
			hideOrganization(manager, { id: organization.id, tenantId: organization.tenantId }, deletedAt)
		);

		organization.deletedAt = deletedAt;
		return organization;
	}

	/**
	 * Restores a soft-deleted organization of the caller's tenant with what its soft delete hid: its invitations,
	 * teams, team memberships, organization memberships and member records come back as they were. The members' last
	 * and default organization stay where the delete moved them; its teams are listed at sign-in again.
	 *
	 * @param id - The organization.
	 * @returns The organization.
	 * @throws NotFoundException when the tenant has no such organization, deleted or not.
	 */
	public async softRecover(id: ID): Promise<Organization> {
		const organization = await this.findOneByIdString(id, { withDeleted: true });

		await this.typeOrmRepository.manager.transaction((manager) =>
			restoreOrganization(manager, { id: organization.id, tenantId: organization.tenantId })
		);

		organization.deletedAt = null;
		return organization;
	}

	/**
	 * Deletes an organization for good, as the CRUD base does, but answers a delete the database refuses because
	 * other records still point at the organization (or at its members) with a 409 that says so, instead of the
	 * base's 404 "The record was not found". Nothing is removed in that case: the statement is rolled back.
	 *
	 * @param criteria - The organization, by id or criteria.
	 * @param options - The base's options.
	 * @returns The delete result.
	 * @throws UnprocessableEntityException (`ORGANIZATION_CHANGE_REFUSED`) when a bound change guard refuses it.
	 * @throws ConflictException (`ORGANIZATION_DELETE_REFUSED`) when the database refuses the delete.
	 */
	public async delete(
		criteria: string | FindOptionsWhere<Organization>,
		options?: LegacyFindOneOptions<Organization>
	): Promise<DeleteResult> {
		await refuseOrganizationDeletion(
			this.changeGuards,
			() => this.organizationsDeletedBy(criteria, options),
			OrganizationDeletionKind.PERMANENT
		);
		try {
			return await super.delete(criteria, options);
		} catch (error) {
			const refusedByReferences = error instanceof NotFoundException && isForeignKeyViolation(error.cause);
			if (refusedByReferences) {
				throw new ConflictException({
					message: ORGANIZATION_DELETE_REFUSED_MESSAGE,
					code: ORGANIZATION_DELETE_REFUSED
				});
			}
			throw error;
		}
	}

	/**
	 * The organizations of the caller's tenant a delete for good names, for the change guards.
	 *
	 * @param criteria - The organization, by id or criteria.
	 * @param options - The delete's options.
	 * @returns The organizations; none when the criteria selects nothing or the database cannot read it (an id that
	 * is not a UUID), which the delete itself then answers as it always has.
	 */
	private async organizationsDeletedBy(
		criteria: string | FindOptionsWhere<Organization>,
		options?: LegacyFindOneOptions<Organization>
	): Promise<Organization[]> {
		const where = deletionCriteria(criteria, options);
		if (Object.keys(where).length === 0) {
			return [];
		}
		const id = (where as { id?: unknown }).id;
		const isMalformedId = typeof id === 'string' && !couldNameAnOrganization(id);
		if (isMalformedId) {
			// An id no UUID form matches names no organization, so there is nothing for a guard to refuse: the delete
			// answers it.
			return [];
		}
		// Soft-deleted organizations included: a delete for good reaches them too.
		return this.find({ where, withDeleted: true });
	}

	/**
	 * Counts what an organization of the caller's tenant holds: teams, projects, members, tracked time, invoices and
	 * estimates, for the confirmation an admin reads before deleting it.
	 *
	 * @param id - The organization.
	 * @returns The counts.
	 * @throws NotFoundException when the tenant has no such live organization.
	 */
	public async countContents(id: ID): Promise<IOrganizationCounts> {
		const organization = await this.findOneByIdString(id);

		return await countOrganizationContents(this.typeOrmRepository.manager, {
			id: organization.id,
			tenantId: organization.tenantId
		});
	}
}

/**
 * The rows a delete for good names, merged as the CRUD base merges them: the criteria, then the options' conditions.
 *
 * @param criteria - The organization, by id or criteria.
 * @param options - The delete's options.
 * @returns The conditions.
 */
function deletionCriteria(
	criteria: string | FindOptionsWhere<Organization>,
	options?: LegacyFindOneOptions<Organization>
): FindOptionsWhere<Organization> {
	const conditions = (options?.where ?? {}) as FindOptionsWhere<Organization>;
	if (typeof criteria === 'string') {
		return { id: criteria, ...conditions };
	}
	return { ...criteria, ...conditions };
}
