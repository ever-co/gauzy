import { Injectable, BadRequestException } from '@nestjs/common';
import { FindOptionsWhere, In, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { BaseEntityEnum, ID, PermissionsEnum } from '@gauzy/contracts';
import { OrganizationVendor } from './organization-vendor.entity';
import { Expense } from '../expense/expense.entity';
import { RequestContext } from './../core/context';
import { assertPlainReferencesNotForeign, PlainReferenceColumns, TenantAwareCrudService } from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { MultiORMEnum } from './../core/utils';
import { prepareSQLQuery as p } from './../database/database.helper';
import { TypeOrmOrganizationVendorRepository } from './repository/type-orm-organization-vendor.repository';
import { MikroOrmOrganizationVendorRepository } from './repository/mikro-orm-organization-vendor.repository';
import { FavoriteService } from '../core/decorators';

/** The ids a vendor holds of rows it has no relation to: its payment term, its tax regime and its party record. */
const ORGANIZATION_VENDOR_REFERENCES: PlainReferenceColumns = {
	paymentTermId: 'payment_term',
	taxRegimeId: 'tax_regime',
	contactId: 'organization_contact'
};

@FavoriteService(BaseEntityEnum.OrganizationVendor)
@Injectable()
export class OrganizationVendorService extends TenantAwareCrudService<OrganizationVendor> {
	constructor(
		typeOrmOrganizationVendorRepository: TypeOrmOrganizationVendorRepository,
		mikroOrmOrganizationVendorRepository: MikroOrmOrganizationVendorRepository
	) {
		super(typeOrmOrganizationVendorRepository, mikroOrmOrganizationVendorRepository);
	}

	/**
	 * @throws ForbiddenException when its payment term, tax regime or party record belongs to another tenant, or when it
	 * names a stored vendor and the caller may not edit vendors.
	 */
	public async create(entity: IPartialEntity<OrganizationVendor>): Promise<OrganizationVendor> {
		await this.assertMayChangeNamedRow(entity, [PermissionsEnum.ALL_ORG_EDIT]);
		await this.assertReferencesNotForeign(entity);
		return await super.create(entity);
	}

	/** @throws ForbiddenException when its payment term, tax regime or party record belongs to another tenant. */
	public async update(
		id: ID | FindOptionsWhere<OrganizationVendor>,
		partialEntity: QueryDeepPartialEntity<OrganizationVendor>
	): Promise<OrganizationVendor | UpdateResult> {
		await this.assertReferencesNotForeign(partialEntity);
		return await super.update(id, partialEntity);
	}

	/**
	 * Holds the plain id columns of a vendor to the caller's tenant: no relation declares them, so the check `create` and
	 * `save` of the CRUD base make does not see them.
	 */
	private async assertReferencesNotForeign(written: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmRepository.manager,
			written,
			ORGANIZATION_VENDOR_REFERENCES,
			RequestContext.currentTenantId()
		);
	}

	async deleteVendor(vendorId) {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				// Check if vendor is used in any expense records via the expenses relation
				const vendor = await this.mikroOrmRepository.findOne({ id: vendorId } as any, {
					populate: ['expenses'] as any[]
				});
				if (vendor && (vendor as any).expenses?.length > 0) {
					throw new BadRequestException("This Vendor can't be deleted because it is used in expense records");
				}
				return await this.delete(vendorId);
			}
			case MultiORMEnum.TypeORM:
			default: {
				const vendor = await this.typeOrmRepository
					.createQueryBuilder('vendor')
					// Quoted through p(): MySQL reads a double-quoted name as a string, so the raw `expense."vendorId"`
					// was a syntax error and no vendor could be deleted there
					.leftJoin(Expense, 'expense', p('"vendor"."id" = "expense"."vendorId"'))
					.where(p('"expense"."vendorId" = :vendorId'), { vendorId: vendorId })
					.getOne();

				if (vendor) {
					throw new BadRequestException("This Vendor can't be deleted because it is used in expense records");
				}

				return await this.delete(vendorId);
			}
		}
	}

	public pagination(filter?: any) {
		if ('where' in filter) {
			const { where } = filter;
			if (where.tags) {
				filter.where.tags = {
					id: In(where.tags)
				};
			}
		}
		return super.paginate(filter);
	}
}
