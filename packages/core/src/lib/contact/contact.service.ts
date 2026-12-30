import { Injectable } from '@nestjs/common';
import { DeleteResult, FindOptionsWhere, IsNull, Not, SaveOptions, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { BaseEntityEnum, IContact, ID, IPagination } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { LegacyFindManyOptions, LegacyFindOneOptions, MultiORMEnum } from '../core/utils';
import { OrganizationContact } from '../organization-contact/organization-contact.entity';
import { websiteDomainOf } from '../organization-contact/organization-contact-keys';
import { TenantAwareCrudService } from './../core/crud';
import { IFindOneOptions, IPartialEntity } from './../core/crud/icrud.service';
import { TypeOrmContactRepository } from './repository/type-orm-contact.repository';
import { MikroOrmContactRepository } from './repository/mikro-orm-contact.repository';
import { Contact } from './contact.entity';
import { readableContactsWhere } from './contact-read-access';
import { FavoriteService } from '../core/decorators';

@FavoriteService(BaseEntityEnum.Contact)
@Injectable()
export class ContactService extends TenantAwareCrudService<Contact> {
	constructor(
		readonly typeOrmContactRepository: TypeOrmContactRepository,
		readonly mikroOrmContactRepository: MikroOrmContactRepository
	) {
		super(typeOrmContactRepository, mikroOrmContactRepository);
	}

	/**
	 * The contacts the caller may read. The favorites list reads through this method too.
	 *
	 * @param filter The find options of the read.
	 * @returns The contacts, and how many match.
	 */
	public override async findAll(filter?: LegacyFindManyOptions<Contact>): Promise<IPagination<Contact>> {
		return await super.findAll({ ...filter, where: readableContactsWhere(filter?.where) });
	}

	/**
	 * A page of the contacts the caller may read.
	 *
	 * @param filter The find options of the read.
	 * @returns The page, and how many contacts match.
	 */
	public override async paginate(filter?: LegacyFindManyOptions<Contact>): Promise<IPagination<Contact>> {
		return await super.paginate({ ...filter, where: readableContactsWhere(filter?.where) });
	}

	/**
	 * How many contacts the caller may read.
	 *
	 * @param options The conditions of the count.
	 * @returns The count.
	 */
	public override async countBy(options?: FindOptionsWhere<Contact>): Promise<number> {
		const where = readableContactsWhere(options);
		if (Array.isArray(where)) {
			return await this.count({ where });
		}
		return await super.countBy(where);
	}

	/**
	 * One contact, when the caller may read it. The writes look their row up through `findOneByIdString`, which stays
	 * as it is: they state a permission of their own.
	 *
	 * @param id The contact to read.
	 * @returns The contact.
	 * @throws NotFoundException when there is no such contact, or the caller may not read it.
	 */
	public async findReadableById(id: ID): Promise<Contact> {
		return await this.findOneByOptions({ where: readableContactsWhere({ id }) });
	}

	/**
	 * Creates contact details, or updates the ones the id names.
	 *
	 * @param entity The contact details.
	 * @returns The stored details.
	 */
	override async create(entity: IPartialEntity<Contact>): Promise<Contact> {
		const contact = await super.create(entity);
		// Details that are new belong to no contact yet
		const { id, website } = entity as Partial<IContact>;
		if (id && website !== undefined) {
			await this.keepWebsiteDomain(contact.id);
		}
		return contact;
	}

	/**
	 * Updates contact details.
	 *
	 * @param id The id of the details, or the conditions they satisfy.
	 * @param partialEntity The columns to write.
	 * @returns The update result, or the updated details, whichever the ORM answers.
	 */
	override async update(
		id: string | FindOptionsWhere<Contact>,
		partialEntity: QueryDeepPartialEntity<Contact>
	): Promise<Contact | UpdateResult> {
		const result = await super.update(id, partialEntity);
		const { website } = (partialEntity ?? {}) as Partial<IContact>;
		if (typeof id === 'string' && website !== undefined) {
			await this.keepWebsiteDomain(id);
		}
		return result;
	}

	/**
	 * Deletes contact details, and with them the `websiteDomain` of the organization contact they belong to. Both or
	 * neither: once the details are gone, a repeated delete finds no contact to clear the domain of.
	 *
	 * @param criteria The id of the details, or the conditions they satisfy.
	 * @param options Further conditions, passed to the base method unchanged.
	 * @returns The delete result.
	 */
	override async delete(
		criteria: string | FindOptionsWhere<Contact>,
		options?: LegacyFindOneOptions<Contact>
	): Promise<DeleteResult> {
		if (typeof criteria !== 'string') {
			return await super.delete(criteria, options);
		}
		return await this.inTransaction((service) => service.deleteWithDomain(criteria, options));
	}

	/**
	 * Soft-deletes contact details. Their website is not read any more, so no contact is compared by it. Both or
	 * neither, as for a delete.
	 *
	 * @param id The id of the details.
	 * @param options Find options, passed to the base method unchanged.
	 * @param saveOptions Save options, passed to the base method unchanged.
	 * @returns The soft-deleted details.
	 */
	override async softRemove(id: ID, options?: IFindOneOptions<Contact>, saveOptions?: SaveOptions): Promise<Contact> {
		return await this.inTransaction((service) => service.softRemoveWithDomain(id, options, saveOptions));
	}

	/**
	 * Restores soft-deleted contact details, and with them the `websiteDomain` of their contact.
	 *
	 * @param id The id of the details.
	 * @param options Find options, passed to the base method unchanged.
	 * @param saveOptions Save options, passed to the base method unchanged.
	 * @returns The restored details.
	 */
	override async softRecover(
		id: ID,
		options?: IFindOneOptions<Contact>,
		saveOptions?: SaveOptions
	): Promise<Contact> {
		const contact = await super.softRecover(id, options, saveOptions);
		await this.keepWebsiteDomain(id);
		return contact;
	}

	/** The delete and the domain it clears, on the repositories `this` carries (see `inTransaction`). */
	private async deleteWithDomain(id: ID, options?: LegacyFindOneOptions<Contact>): Promise<DeleteResult> {
		// Read first: the foreign key empties the `contactId` of the owner, and nothing leads to it after that
		const owner = await this.ownerOf(id);
		const result = await super.delete(id, options);
		if (owner) {
			await this.writeWebsiteDomain(owner.id, null, null);
		}
		return result;
	}

	/** The soft delete and the domain it clears, on the repositories `this` carries (see `inTransaction`). */
	private async softRemoveWithDomain(
		id: ID,
		options?: IFindOneOptions<Contact>,
		saveOptions?: SaveOptions
	): Promise<Contact> {
		const contact = await super.softRemove(id, options, saveOptions);
		const owner = await this.ownerOf(id);
		if (owner) {
			await this.writeWebsiteDomain(owner.id, id, null);
		}
		return contact;
	}

	/**
	 * Runs `work` in one transaction on the ORM the installation runs. On TypeORM it gets a view of this service whose
	 * repository is the transaction's. On MikroORM the repositories follow the transaction on their own.
	 *
	 * @param work The writes, run on the service it is given.
	 * @returns What the writes answered.
	 */
	private async inTransaction<R>(work: (service: ContactService) => Promise<R>): Promise<R> {
		if (this.ormType === MultiORMEnum.MikroORM) {
			return await this.mikroOrmRepository.getEntityManager().transactional(() => work(this));
		}
		return await this.typeOrmRepository.manager.transaction(async (manager) => {
			// A view, not a copy: every other member is this service's own, read through the prototype
			const service: ContactService = Object.create(this, {
				typeOrmRepository: { value: manager.getRepository(Contact), configurable: true }
			});
			return await work(service);
		});
	}

	/**
	 * Keeps the `websiteDomain` of the organization contact these details belong to.
	 *
	 * The website is a member of the details and the domain a member of the contact, and a write of the details alone
	 * does not reach the subscriber that keeps the other keys. The contact is written only when its domain changes.
	 *
	 * The domain follows the website that is stored, not the one this request sent, and the website is read again after
	 * the domain is written: another request can store a new one in between. Whichever request writes the domain last
	 * thus sees the website it belongs to, without a row lock, which SQLite does not have.
	 *
	 * @param contactId The id of the details that were written.
	 */
	private async keepWebsiteDomain(contactId: ID): Promise<void> {
		let stored = await this.storedWebsiteOf(contactId);
		let website: string | null;
		do {
			website = stored;
			const owner = await this.ownerOf(contactId);
			if (!owner) {
				return;
			}
			const websiteDomain = websiteDomainOf(website);
			if ((owner.websiteDomain ?? null) !== websiteDomain) {
				await this.writeWebsiteDomain(owner.id, contactId, websiteDomain);
			}
			stored = await this.storedWebsiteOf(contactId);
		} while (stored !== website);
	}

	/**
	 * The website these details hold now, or `null` when they have none or are deleted.
	 *
	 * @param contactId The id of the details.
	 */
	private async storedWebsiteOf(contactId: ID): Promise<string | null> {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			return null;
		}
		const details =
			this.ormType === MultiORMEnum.MikroORM
				? await this.mikroOrmRepository
						.getEntityManager()
						.findOne(Contact, { id: contactId, tenant: tenantId } as never, { disableIdentityMap: true })
				: await this.typeOrmRepository.findOne({
						select: { id: true, website: true },
						where: { id: contactId, tenantId }
					});
		return details?.website ?? null;
	}

	/**
	 * The organization contact these details belong to, if they belong to one. A soft-deleted one counts: it can be
	 * recovered, and nothing works its domain out again then.
	 *
	 * @param contactId The id of the details.
	 */
	private async ownerOf(contactId: ID): Promise<Pick<OrganizationContact, 'id' | 'websiteDomain'> | null> {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			return null;
		}
		if (this.ormType === MultiORMEnum.MikroORM) {
			return await this.mikroOrmRepository
				.getEntityManager()
				.findOne(OrganizationContact, { contact: contactId, tenant: tenantId } as never, {
					disableIdentityMap: true,
					filters: false
				});
		}
		return await this.typeOrmRepository.manager.findOne(OrganizationContact, {
			select: { id: true, websiteDomain: true },
			where: { contactId, tenantId },
			withDeleted: true
		});
	}

	/**
	 * Writes the `websiteDomain` of an organization contact, as long as it still has the details stated. One that has no
	 * domain is not written to clear it, so its change time stays.
	 *
	 * @param id The id of the organization contact.
	 * @param contactId The id of its details, or `null` once they are deleted.
	 * @param websiteDomain The domain to store.
	 */
	private async writeWebsiteDomain(id: ID, contactId: ID | null, websiteDomain: string | null): Promise<void> {
		const tenantId = RequestContext.currentTenantId();
		const clears = websiteDomain === null;

		if (this.ormType === MultiORMEnum.MikroORM) {
			await this.mikroOrmRepository.getEntityManager().nativeUpdate(
				OrganizationContact,
				{
					id,
					tenant: tenantId,
					contact: contactId,
					...(clears ? { websiteDomain: { $ne: null } } : {})
				} as never,
				// `nativeUpdate` runs no `onUpdate` hook, so the change time TypeORM maintains is stated.
				{ websiteDomain, updatedAt: new Date() } as never,
				// A native update leaves soft-deleted rows out otherwise, which TypeORM's does not
				{ filters: false }
			);
			return;
		}

		await this.typeOrmRepository.manager.update(
			OrganizationContact,
			{
				id,
				tenantId,
				contactId: contactId ?? IsNull(),
				...(clears ? { websiteDomain: Not(IsNull()) } : {})
			},
			{ websiteDomain }
		);
	}
}
