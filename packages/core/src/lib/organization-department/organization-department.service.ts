import { Injectable } from '@nestjs/common';
import { IEmployee } from '@gauzy/contracts';
import { In, Like } from 'typeorm';
import { OrganizationDepartment } from './organization-department.entity';
import { TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { asEmployeeLinks } from './../employee/former-employees';
import { RequestContext } from './../core/context';
import { MultiORMEnum } from './../core/utils';
import { TypeOrmOrganizationDepartmentRepository } from './repository/type-orm-organization-department.repository';
import { MikroOrmOrganizationDepartmentRepository } from './repository/mikro-orm-organization-department.repository';

@Injectable()
export class OrganizationDepartmentService extends TenantAwareCrudService<OrganizationDepartment> {
	constructor(
		typeOrmOrganizationDepartmentRepository: TypeOrmOrganizationDepartmentRepository,
		mikroOrmOrganizationDepartmentRepository: MikroOrmOrganizationDepartmentRepository
	) {
		super(typeOrmOrganizationDepartmentRepository, mikroOrmOrganizationDepartmentRepository);
	}

	/**
	 * Saves the record with links to its members. The employees themselves are edited on their own routes, which ask
	 * for their own permissions.
	 *
	 * @param entity The record, with its members as ids or as whole employees.
	 * @returns The stored record.
	 */
	public override async create(entity: IPartialEntity<OrganizationDepartment>): Promise<OrganizationDepartment> {
		const { members } = entity as { members?: IEmployee[] };
		if (!Array.isArray(members)) {
			return await super.create(entity);
		}
		return await super.create({
			...entity,
			members: asEmployeeLinks(members)
		} as IPartialEntity<OrganizationDepartment>);
	}

	/**
	 * The departments of an employee, in the caller's tenant.
	 *
	 * Both queries bypass the scoping of `TenantAwareCrudService`, and an employee id is not a secret (public team
	 * pages show them): without the tenant condition, an employee id of another tenant answered that tenant's
	 * departments (GHSA-gwpq-mmw7-vx85 class). No tenant in the request context, no departments.
	 *
	 * @param id The employee.
	 * @returns The departments the employee is a member of.
	 */
	async findByEmployee(id: string): Promise<any> {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			return [];
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const items = await this.mikroOrmRepository.find({ members: { id }, tenantId } as any);
				return items.map((e) => this.serialize(e));
			}
			case MultiORMEnum.TypeORM:
			default:
				return await this.typeOrmRepository
					.createQueryBuilder('organization_department')
					.leftJoin('organization_department.members', 'member')
					.where('member.id = :id', { id })
					.andWhere('organization_department.tenantId = :tenantId', { tenantId })
					.getMany();
		}
	}

	/**
	 *
	 * @param filter
	 * @returns
	 */
	public pagination(filter?: any) {
		if ('where' in filter) {
			const { where } = filter;
			if ('name' in where) {
				const { name } = where;
				filter.where.name = Like(`%${name}%`);
			}
			if ('tags' in where) {
				const { tags } = where;
				filter.where.tags = {
					id: In(tags)
				};
			}
		}
		return super.paginate(filter);
	}
}
