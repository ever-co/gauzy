import { Injectable } from '@nestjs/common';
import { FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { BaseEntityEnum, IContact, ID } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { MultiORMEnum } from '../core/utils';
import { OrganizationContact } from '../organization-contact/organization-contact.entity';
import { websiteDomainOf } from '../organization-contact/organization-contact-keys';
import { TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { TypeOrmContactRepository } from './repository/type-orm-contact.repository';
import { MikroOrmContactRepository } from './repository/mikro-orm-contact.repository';
import { Contact } from './contact.entity';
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
			await this.keepWebsiteDomain(contact.id, website);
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
			await this.keepWebsiteDomain(id, website);
		}
		return result;
	}

	/**
	 * Keeps the `websiteDomain` of the organization contact these details belong to.
	 *
	 * The website is a member of the details and the domain a member of the contact, and a write of the details alone
	 * does not reach the subscriber that keeps the other keys. The contact is written only when its domain changes.
	 *
	 * @param contactId The id of the details that were written.
	 * @param website The website they were written with.
	 */
	private async keepWebsiteDomain(contactId: ID, website: string | null): Promise<void> {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			return;
		}
		const websiteDomain = websiteDomainOf(website);

		if (this.ormType === MultiORMEnum.MikroORM) {
			const em = this.mikroOrmRepository.getEntityManager();
			const owner = await em.findOne(OrganizationContact, { contact: contactId, tenant: tenantId } as never, {
				disableIdentityMap: true
			});
			if (owner && owner.websiteDomain !== websiteDomain) {
				// `nativeUpdate` runs no `onUpdate` hook, so the change time TypeORM maintains is stated.
				await em.nativeUpdate(
					OrganizationContact,
					{ id: owner.id, tenant: tenantId } as never,
					{ websiteDomain, updatedAt: new Date() } as never
				);
			}
			return;
		}

		const { manager } = this.typeOrmRepository;
		const owner = await manager.findOne(OrganizationContact, {
			select: { id: true, websiteDomain: true },
			where: { contactId, tenantId }
		});
		if (owner && owner.websiteDomain !== websiteDomain) {
			await manager.update(OrganizationContact, { id: owner.id, tenantId }, { websiteDomain });
		}
	}
}
