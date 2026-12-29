import { Injectable } from '@nestjs/common';
import { IEmployee } from '@gauzy/contracts';
import { TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { asEmployeeLinks } from './../employee/former-employees';
import { OrganizationEmploymentType } from './organization-employment-type.entity';
import { TypeOrmOrganizationEmploymentTypeRepository } from './repository/type-orm-organization-employment-type.repository';
import { MikroOrmOrganizationEmploymentTypeRepository } from './repository/mikro-orm-organization-employment-type.repository';

@Injectable()
export class OrganizationEmploymentTypeService extends TenantAwareCrudService<OrganizationEmploymentType> {
	constructor(
		typeOrmOrganizationEmploymentTypeRepository: TypeOrmOrganizationEmploymentTypeRepository,
		mikroOrmOrganizationEmploymentTypeRepository: MikroOrmOrganizationEmploymentTypeRepository
	) {
		super(typeOrmOrganizationEmploymentTypeRepository, mikroOrmOrganizationEmploymentTypeRepository);
	}

	/**
	 * Saves the record with links to its members. The employees themselves are edited on their own routes, which ask
	 * for their own permissions.
	 *
	 * @param entity The record, with its members as ids or as whole employees.
	 * @returns The stored record.
	 */
	public override async create(entity: IPartialEntity<OrganizationEmploymentType>): Promise<OrganizationEmploymentType> {
		const { members } = entity as { members?: IEmployee[] };
		if (!Array.isArray(members)) {
			return await super.create(entity);
		}
		return await super.create({
			...entity,
			members: asEmployeeLinks(members)
		} as IPartialEntity<OrganizationEmploymentType>);
	}
}
