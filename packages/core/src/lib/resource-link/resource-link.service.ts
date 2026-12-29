import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DeleteResult, FindOptionsWhere, IsNull, Not, SaveOptions, UpdateResult } from 'typeorm';
import {
	IPagination,
	IRecordLink,
	IRecordLinkInput,
	IRecordLinksQuery,
	IRecordLinkView,
	IRecordRef,
	IRecordUnlinkOptions,
	IResourceLink,
	IResourceLinkCreateInput,
	IResourceLinkUpdateInput,
	ID,
	BaseEntityEnum,
	ActorTypeEnum,
	ActionTypeEnum,
	RecordLinkDirectionEnum,
	RecordLinkedByEnum,
	RecordLinkRoleEnum
} from '@gauzy/contracts';
import { assertEntityReferenceNotForeign } from '../core/crud/plain-reference-ownership.helper';
import { TenantAwareCrudService } from './../core/crud/tenant-aware-crud.service';
import { IFindOneOptions } from '../core/crud/icrud.service';
import { ITryRequest } from '../core/crud/try-request';
import { LegacyFindManyOptions, LegacyFindOneOptions, MultiORMEnum } from '../core/utils';
import { RequestContext } from '../core/context/request-context';
import { assertCallerIsAuthorOrTenantAdmin, isCallerTenantAdmin, withoutAuthorChange } from '../shared/ownership';
import { EmployeeService } from '../employee/employee.service';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { IStoredRecord, RecordReaderService } from '../record-type/record-reader.service';
import { RECORD_LINK_ROLE_MAX_LENGTH, RECORD_LINK_TYPE_MAX_LENGTH, ResourceLink } from './resource-link.entity';
import { recordKey, toRecordLink, urlLinksOnly, viewedFrom } from './resource-link.rows';
import { TypeOrmResourceLinkRepository } from './repository/type-orm-resource-link.repository';
import { MikroOrmResourceLinkRepository } from './repository/mikro-orm-resource-link.repository';

/** The columns of the unique key two linked records share. */
type RecordLinkKey = Pick<ResourceLink, 'entity' | 'entityId' | 'targetEntity' | 'targetEntityId'>;

/** Refuses what the columns of a link between two records cannot hold. */
function assertRecordLinkFields({ target }: IRecordLinkInput, role: string, linkedBy: RecordLinkedByEnum): void {
	if (!Object.values(RecordLinkedByEnum).includes(linkedBy)) {
		throw new BadRequestException('Unknown maker of a link between records');
	}
	if (!role || role.length > RECORD_LINK_ROLE_MAX_LENGTH) {
		throw new BadRequestException(`The role of a link has 1 to ${RECORD_LINK_ROLE_MAX_LENGTH} characters`);
	}
	if (target.recordType.length > RECORD_LINK_TYPE_MAX_LENGTH) {
		throw new BadRequestException(
			`A record can be linked to when its type key has at most ${RECORD_LINK_TYPE_MAX_LENGTH} characters`
		);
	}
}

/**
 * The links records carry, of two kinds kept apart.
 *
 * - Links to a URL are what the resource link routes and panels read and write. Every method below that the routes use
 *   answers these only, so a link to another record is not listed, counted, changed or removed through them.
 * - Links between two records are made, removed and read with {@link link}, {@link unlink} and {@link linksOf} only,
 *   which check the two records. No route reaches them: the feature that offers one brings its own, with its
 *   permissions.
 */
@Injectable()
export class ResourceLinkService extends TenantAwareCrudService<ResourceLink> {
	constructor(
		readonly typeOrmResourceLinkRepository: TypeOrmResourceLinkRepository,
		readonly mikroOrmResourceLinkRepository: MikroOrmResourceLinkRepository,
		private readonly _employeeService: EmployeeService,
		private readonly _activityLogService: ActivityLogService,
		private readonly _recordReader: RecordReaderService
	) {
		super(typeOrmResourceLinkRepository, mikroOrmResourceLinkRepository);
	}

	/**
	 * A caller with no employee record (a viewer, a candidate) who may not act for others reads the links they
	 * recorded, and an administrator every one. The CRUD base keeps a member to those of their own employee, and
	 * answered such a caller the ones of the whole organization.
	 */
	protected override findConditionsWithoutOwnEmployee(): FindOptionsWhere<ResourceLink> {
		if (isCallerTenantAdmin()) {
			return super.findConditionsWithoutOwnEmployee();
		}
		const userId = RequestContext.currentUserId();
		return userId ? { createdByUserId: userId } : this.neverMatchingEmployeeCondition();
	}

	/**
	 * @description Create a new Resource Link
	 * @param {IResourceLinkCreateInput} input - The data required to create a resource link.
	 * @returns A promise that resolves to the created resource link entity.
	 * @memberof ResourceLinkService
	 */
	async create(input: IResourceLinkCreateInput): Promise<IResourceLink> {
		this.assertStatesUrl(input.url);

		await assertEntityReferenceNotForeign(
			this.typeOrmResourceLinkRepository.manager,
			input,
			RequestContext.currentTenantId()
		);

		try {
			// Retrieve the tenantId from the request context or fall back to input value
			const tenantId = RequestContext.currentTenantId() ?? input.tenantId;

			// The link's author is the caller's own employee (also for CHANGE_SELECTED_EMPLOYEE holders, for whom
			// currentEmployeeId() is null), never one the body names: a caller with no employee record used to file a
			// link as written by any employee it named, and its author may change and remove it (owner decision 2,
			// 2026-10-22). Such a caller files an employee-less link, which `createdByUserId` still ties to them.
			const employeeId = RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId;

			// Destructure the input data to use in entity creation
			const { ...entity } = input;

			// Validate that the employee exists — only a real id can be looked up (an empty one used to
			// match an arbitrary employee and pass vacuously); a caller with no employee identity keeps
			// creating an employee-less link, as before.
			if (employeeId) {
				const employee = await this._employeeService.findOneByIdString(employeeId);
				if (!employee) {
					throw new NotFoundException(`Employee with id ${employeeId} not found`);
				}
			}

			// Create and return the resource link, passing the necessary entity data
			const resourceLink = await super.create({
				...entity,
				employeeId,
				tenantId // Ensure tenantId is included in the entity
			});

			// Generate the activity log
			this._activityLogService.logActivity<ResourceLink>(
				BaseEntityEnum.ResourceLink,
				ActionTypeEnum.Created,
				ActorTypeEnum.User,
				resourceLink.id,
				resourceLink.title,
				resourceLink,
				resourceLink.organizationId,
				tenantId
			);

			return resourceLink;
		} catch (error) {
			console.log(`Error creating resource link: ${error.message}`, error);
			throw new BadRequestException('Error creating resource link', error);
		}
	}

	/**
	 * @description Update an existing Resource Link
	 * @param {ID} id - The ID of the resource link to update.
	 * @param {IResourceLinkUpdateInput} input - The data to update the resource link.
	 * @returns A promise that resolves to the updated resource link entity, or an update result.
	 * @memberof ResourceLinkService
	 */
	async update(id: ID, input: IResourceLinkUpdateInput): Promise<IResourceLink | UpdateResult> {
		if (input.url !== undefined) {
			this.assertStatesUrl(input.url);
		}

		try {
			// Retrieve the existing resource link by ID
			const resourceLink = await this.readToCheckAuthor(id, false);

			if (!resourceLink) {
				// If the resource link is not found, throw an exception
				throw new BadRequestException('Resource Link not found');
			}

			// Only its author, or a tenant administrator, may change it ({@link assertCallerMayChange})
			this.assertCallerMayChangeLink(resourceLink);
			await assertEntityReferenceNotForeign(
				this.typeOrmResourceLinkRepository.manager,
				input as Partial<IResourceLink>,
				RequestContext.currentTenantId(),
				async () => resourceLink
			);

			// Perform the update by creating a new resource link with the updated data; the patch cannot say
			// someone else wrote it
			const updatedResourceLink = await super.create({
				...withoutAuthorChange(input, ['employeeId', 'employee']),
				id // Ensure the ID is passed along with the updated data
			});

			// Generate the activity log for the update action
			const { organizationId, tenantId } = updatedResourceLink;
			this._activityLogService.logActivity<ResourceLink>(
				BaseEntityEnum.ResourceLink,
				ActionTypeEnum.Updated,
				ActorTypeEnum.User,
				resourceLink.id,
				`${resourceLink.title} for ${resourceLink.entity}`,
				updatedResourceLink,
				organizationId,
				tenantId,
				resourceLink,
				input
			);

			// Return the updated resource link entity or update result
			return updatedResourceLink;
		} catch (error) {
			// A refused change keeps its status
			if (error instanceof ForbiddenException) {
				throw error;
			}
			// Handle any errors appropriately
			console.log(`An error occurred while updating the resource link: ${error.message}`, error);
			throw new BadRequestException('An error occurred while updating the resource link', error);
		}
	}

	/**
	 * Removes a resource link (`DELETE /resource-link/:id`, `deleteResourceLink`), if the caller wrote it or
	 * administers the tenant. A call with object criteria is a service-level call and keeps the base behaviour.
	 * The id of a link to a record removes nothing: {@link unlink} does that.
	 *
	 * @param criteria - The link's id, or criteria.
	 * @param options - Additional where conditions, passed to the base method unchanged.
	 * @returns The delete result.
	 */
	public async delete(
		criteria: string | FindOptionsWhere<ResourceLink>,
		options?: LegacyFindOneOptions<ResourceLink>
	): Promise<DeleteResult> {
		if (typeof criteria === 'string') {
			await this.assertCallerMayChange(criteria, true);

			return super.delete(criteria, this.urlLinksRead(options));
		}

		return super.delete(criteria, options);
	}

	/**
	 * Withdraws a resource link (`DELETE /resource-link/:id/soft`, `softDeleteResourceLink`), if the caller wrote
	 * it or administers the tenant.
	 *
	 * @param id - The link to withdraw.
	 * @param options - Find options, passed to the base method unchanged.
	 * @param saveOptions - Save options, passed to the base method unchanged.
	 * @returns The withdrawn link.
	 */
	public async softRemove(
		id: ID,
		options?: IFindOneOptions<ResourceLink>,
		saveOptions?: SaveOptions
	): Promise<ResourceLink> {
		await this.assertCallerMayChange(id, false);

		return super.softRemove(id, options, saveOptions);
	}

	/**
	 * Restores a withdrawn resource link (`PUT /resource-link/:id/recover`, `recoverResourceLink`), if the caller
	 * wrote it or administers the tenant.
	 *
	 * @param id - The link to restore.
	 * @param options - Find options, passed to the base method unchanged.
	 * @param saveOptions - Save options, passed to the base method unchanged.
	 * @returns The restored link.
	 */
	public async softRecover(
		id: ID,
		options?: IFindOneOptions<ResourceLink>,
		saveOptions?: SaveOptions
	): Promise<ResourceLink> {
		await this.assertCallerMayChange(id, true);

		return super.softRecover(id, options, saveOptions);
	}

	/**
	 * Who may change a resource link: the one who wrote it — the user who created it, or the employee it names as
	 * its author (`employeeId`, stamped from the request by `create`) — or a tenant administrator (owner decision 2,
	 * 2026-10-22). The link routes state no permission, so before this any member of the tenant could rewrite,
	 * withdraw or remove another member's link; a caller without `CHANGE_SELECTED_EMPLOYEE` was held to their own
	 * employee's rows by the CRUD base, but a holder of it, or a caller with no employee record, was not.
	 *
	 * The read is the tenant-scoped one, so a link of another tenant, or one that is not there, is still a 404.
	 *
	 * @param id - The link's id.
	 * @param withDeleted - Whether a withdrawn link counts (a recovery, and a removal, act on one).
	 * @throws ForbiddenException when the caller neither wrote it nor administers the tenant.
	 */
	private async assertCallerMayChange(id: ID, withDeleted: boolean): Promise<void> {
		if (isCallerTenantAdmin()) {
			return;
		}

		this.assertCallerMayChangeLink(await this.readToCheckAuthor(id, withDeleted));
	}

	/**
	 * The link an ownership check is made on. One that a caller with no employee record does not read
	 * ({@link findConditionsWithoutOwnEmployee}) is still refused as somebody else's, not answered as missing.
	 */
	private async readToCheckAuthor(id: ID, withDeleted: boolean): Promise<ResourceLink> {
		const read = () => this.findOneByIdString(id, withDeleted ? { withDeleted: true } : undefined);
		if (RequestContext.currentEmployeeId()) {
			return await read();
		}
		return await this.withoutEmployeeFilter(read);
	}

	/**
	 * {@link assertCallerMayChange}, for a link already read.
	 *
	 * @param resourceLink - The link, as stored.
	 * @throws ForbiddenException when the caller neither wrote it nor administers the tenant.
	 */
	private assertCallerMayChangeLink(resourceLink: ResourceLink): void {
		assertCallerIsAuthorOrTenantAdmin(
			{ userId: resourceLink.createdByUserId, employeeId: resourceLink.employeeId },
			'a resource link'
		);
	}

	/*
	|--------------------------------------------------------------------------
	| Links between two records
	|--------------------------------------------------------------------------
	*/

	/**
	 * Links one record to another.
	 *
	 * A person links two records they may read. The platform's own work (`linkedBy` `SYSTEM`, `MATCH` or `INTAKE`) links
	 * any two records of the tenant, also without a signed-in user when it states the tenant. Whether the caller may
	 * make links at all is for the calling feature to check.
	 *
	 * A background job calls this, and {@link unlink}, inside `runInMikroOrmContext`, as it does every service: only a
	 * request brings a MikroORM context of its own.
	 *
	 * @param input The two records, how they are linked and who links them.
	 * @returns The link.
	 * @throws BadRequestException when the input is not a link between two records, or a person links records of a type
	 *   that does not state who may read them.
	 * @throws NotFoundException when one of the records does not exist, or a person may not read it.
	 * @throws ConflictException when the first record is already linked to the second.
	 */
	async link(input: IRecordLinkInput): Promise<IRecordLink> {
		const role = input.role ?? RecordLinkRoleEnum.RELATED;
		const linkedBy = input.linkedBy ?? RecordLinkedByEnum.PERSON;
		assertRecordLinkFields(input, role, linkedBy);

		const tenantId = this.tenantOfRecords(input.tenantId);
		const source = await this.recordToLink(input.source, linkedBy, tenantId);
		const target = await this.recordToLink(input.target, linkedBy, tenantId);
		const key: RecordLinkKey = {
			entity: input.source.recordType as BaseEntityEnum,
			entityId: source.id,
			targetEntity: input.target.recordType,
			targetEntityId: target.id
		};
		if (key.entity === key.targetEntity && key.entityId === key.targetEntityId) {
			throw new BadRequestException('A record cannot be linked to itself');
		}

		await this.assertNotLinked(key, tenantId);
		try {
			await this.saveWithoutEnrichment({
				...key,
				role,
				linkedBy,
				title: '',
				tenantId,
				organizationId: source.organizationId ?? target.organizationId,
				createdByUserId: RequestContext.currentUserId()
			});
		} catch (error) {
			// Somebody else linked the two records since they were looked up: the unique key refused this row.
			await this.assertNotLinked(key, tenantId);
			throw error;
		}

		return toRecordLink(await this.recordLinkBetween(key, tenantId));
	}

	/**
	 * Removes a link between two records. The records stay.
	 *
	 * A person removes a link between two records they may read. Whether the caller may remove links at all is for the
	 * calling feature to check.
	 *
	 * @param id The link.
	 * @param options Who removes it, and the tenant when nobody is signed in.
	 * @throws NotFoundException when there is no such link between two records, or a person may not read them both.
	 */
	async unlink(id: ID, options: IRecordUnlinkOptions = {}): Promise<void> {
		const tenantId = this.tenantOfRecords(options.tenantId);
		const byPerson = (options.unlinkedBy ?? RecordLinkedByEnum.PERSON) === RecordLinkedByEnum.PERSON;

		const rows = isUUID(id) ? await this.recordLinks([{ id, tenantId, targetEntityId: Not(IsNull()) }]) : [];
		const links = rows.map(toRecordLink);
		const [link] = byPerson ? await this.withReadableRecords(links) : links;
		if (!link) {
			throw new NotFoundException('The link was not found');
		}

		if (this.ormType === MultiORMEnum.MikroORM) {
			await this.mikroOrmRepository.nativeDelete({ id: link.id, tenantId });
		} else {
			await this.typeOrmRepository.delete({ id: link.id, tenantId });
		}
	}

	/**
	 * The records a record is linked to, in both directions, for the signed-in user. A link is answered when the user
	 * may read both of its records; one they may not is left out without a trace.
	 *
	 * @param ref The record.
	 * @param query The direction to answer; both when it is not stated.
	 * @returns The links, the oldest first; none when the user may not read the record, or nobody is signed in.
	 */
	async linksOf(ref: IRecordRef, { direction }: IRecordLinksQuery = {}): Promise<IRecordLinkView[]> {
		const [stored] = await this._recordReader.readable(ref.recordType, [ref.recordId]);
		if (!stored) {
			return [];
		}

		const tenantId = RequestContext.currentTenantId();
		const record: IRecordRef = { recordType: ref.recordType, recordId: stored.id };
		const outgoing: FindOptionsWhere<ResourceLink> = {
			tenantId,
			entity: record.recordType as BaseEntityEnum,
			entityId: record.recordId,
			targetEntityId: Not(IsNull())
		};
		const incoming: FindOptionsWhere<ResourceLink> = {
			tenantId,
			targetEntity: record.recordType,
			targetEntityId: record.recordId
		};
		const rows = await this.recordLinks([
			...(direction === RecordLinkDirectionEnum.INCOMING ? [] : [outgoing]),
			...(direction === RecordLinkDirectionEnum.OUTGOING ? [] : [incoming])
		]);

		const links = await this.withReadableRecords(rows.map(toRecordLink));
		return links.map((link) => viewedFrom(link, record));
	}

	/** The tenant links are made and removed in: the request's own, or the one work without a request states. */
	private tenantOfRecords(stated?: ID): ID {
		const tenantId = RequestContext.currentTenantId() ?? stated;
		if (!tenantId) {
			throw new BadRequestException('A link between records needs a tenant');
		}
		return tenantId;
	}

	/** One of the two records to link: any of the tenant's for the platform's own work, a readable one for a person. */
	private async recordToLink(ref: IRecordRef, linkedBy: RecordLinkedByEnum, tenantId: ID): Promise<IStoredRecord> {
		const byPerson = linkedBy === RecordLinkedByEnum.PERSON;
		if (byPerson && !this._recordReader.statesReaders(ref.recordType)) {
			throw new BadRequestException(`A ${ref.recordType} record cannot be linked by a person yet`);
		}

		const [record] = byPerson
			? await this._recordReader.readable(ref.recordType, [ref.recordId])
			: await this._recordReader.existing(ref.recordType, [ref.recordId], tenantId);
		if (!record) {
			throw new NotFoundException(`The ${ref.recordType} record was not found`);
		}
		return record;
	}

	/** Refuses a second link from one record to another. */
	private async assertNotLinked(key: RecordLinkKey, tenantId: ID): Promise<void> {
		if (await this.recordLinkBetween(key, tenantId)) {
			throw new ConflictException('These two records are already linked');
		}
	}

	private async recordLinkBetween(key: RecordLinkKey, tenantId: ID): Promise<ResourceLink | undefined> {
		const [link] = await this.recordLinks([{ ...key, tenantId }]);
		return link;
	}

	/**
	 * The rows that link two records, whoever made them and in whatever organization they are filed: who may see one
	 * depends on its two records, never on the row.
	 */
	private async recordLinks(where: FindOptionsWhere<ResourceLink>[]): Promise<ResourceLink[]> {
		return await this.withoutEmployeeFilter(() =>
			this.withoutOrganizationBoundary(() => super.find({ where, order: { createdAt: 'ASC', id: 'ASC' } }))
		);
	}

	/** The links whose two records the signed-in user may read. */
	private async withReadableRecords(links: IRecordLink[]): Promise<IRecordLink[]> {
		const idsByType = new Map<string, ID[]>();
		for (const { recordType, recordId } of links.flatMap(({ source, target }) => [source, target])) {
			const ids = idsByType.get(recordType);
			if (ids) {
				ids.push(recordId);
			} else {
				idsByType.set(recordType, [recordId]);
			}
		}

		const readable = new Set<string>();
		for (const [recordType, ids] of idsByType) {
			for (const { id } of await this._recordReader.readable(recordType, ids)) {
				readable.add(recordKey({ recordType, recordId: id }));
			}
		}

		return links.filter(({ source, target }) => readable.has(recordKey(source)) && readable.has(recordKey(target)));
	}

	/*
	|--------------------------------------------------------------------------
	| Reads of links to a URL: every read the base offers, without the links between two records
	|--------------------------------------------------------------------------
	*/

	public async count(options?: LegacyFindManyOptions<ResourceLink>): Promise<number> {
		return await super.count(this.urlLinksRead(options));
	}

	public async countBy(options?: FindOptionsWhere<ResourceLink>): Promise<number> {
		return await super.countBy(urlLinksOnly(options) as FindOptionsWhere<ResourceLink>);
	}

	public async findAll(filter?: LegacyFindManyOptions<ResourceLink>): Promise<IPagination<ResourceLink>> {
		return await super.findAll(this.urlLinksRead(filter));
	}

	public async find(filter?: LegacyFindManyOptions<ResourceLink>): Promise<ResourceLink[]> {
		return await super.find(this.urlLinksRead(filter));
	}

	public async paginate(filter?: LegacyFindManyOptions<ResourceLink>): Promise<IPagination<ResourceLink>> {
		return await super.paginate(this.urlLinksRead(filter));
	}

	public async findOneOrFailByIdString(
		id: ID,
		options?: LegacyFindOneOptions<ResourceLink>
	): Promise<ITryRequest<ResourceLink>> {
		return await super.findOneOrFailByIdString(id, this.urlLinksRead(options));
	}

	public async findOneOrFailByOptions(
		options?: LegacyFindOneOptions<ResourceLink>
	): Promise<ITryRequest<ResourceLink>> {
		return await super.findOneOrFailByOptions(this.urlLinksRead(options));
	}

	public async findOneOrFailByWhereOptions(
		options: FindOptionsWhere<ResourceLink>
	): Promise<ITryRequest<ResourceLink>> {
		return await super.findOneOrFailByWhereOptions(urlLinksOnly(options) as FindOptionsWhere<ResourceLink>);
	}

	public async findOneByIdString(id: ID, options?: LegacyFindOneOptions<ResourceLink>): Promise<ResourceLink> {
		return await super.findOneByIdString(id, this.urlLinksRead(options));
	}

	public async findOneByOptions(options: LegacyFindOneOptions<ResourceLink>): Promise<ResourceLink> {
		return await super.findOneByOptions(this.urlLinksRead(options));
	}

	public async findOneByWhereOptions(options: FindOptionsWhere<ResourceLink>): Promise<ResourceLink> {
		return await super.findOneByWhereOptions(urlLinksOnly(options) as FindOptionsWhere<ResourceLink>);
	}

	/** Find options that match only links to a URL, among those the given ones match. */
	private urlLinksRead<O extends LegacyFindOneOptions<ResourceLink>>(options?: O): O {
		return { ...options, where: urlLinksOnly(options?.where as FindOptionsWhere<ResourceLink>) } as O;
	}

	/** Refuses a link without a URL: the column takes none, for the links between two records only. */
	private assertStatesUrl(url: string | null | undefined): void {
		if (url === undefined || url === null) {
			throw new BadRequestException('A resource link needs a URL');
		}
	}
}
