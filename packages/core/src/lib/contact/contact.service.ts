import { Injectable } from '@nestjs/common';
import { FindOptionsWhere } from 'typeorm';
import { BaseEntityEnum, ID, IPagination } from '@gauzy/contracts';
import { TenantAwareCrudService } from './../core/crud';
import { LegacyFindManyOptions } from './../core/utils';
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
}
