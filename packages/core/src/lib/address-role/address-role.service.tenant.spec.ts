// Loads the entity graph first, as the application does.
import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { DataSource, EntitySchema } from 'typeorm';
import { Address } from '../address/address.entity';
import { RequestContext } from '../core/context/request-context';
import { AddressRole } from './address-role.entity';
import { AddressRoleEnum } from './address-role.enums';
import { AddressRoleService } from './address-role.service';

/**
 * A role names its address by a plain column, and one address plays a role once whoever filed it. A role is therefore
 * not filed for an address of another tenant, which could no longer file it itself.
 */
const SCOPE = { tenantId: 'tenant-1', organizationId: 'organization-1' };

const AddressSchema = new EntitySchema<any>({
	name: 'Address',
	target: Address,
	tableName: 'address',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar', nullable: true },
		deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
	}
});

const AddressRoleSchema = new EntitySchema<any>({
	name: 'AddressRole',
	target: AddressRole,
	tableName: 'address_role',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		addressId: { type: 'varchar' },
		role: { type: 'varchar' },
		isDefault: { type: 'boolean', default: false },
		metadata: { type: 'simple-json', nullable: true }
	}
});

describe('AddressRoleService.assign: whose address a role may be filed for', () => {
	let dataSource: DataSource;
	let service: AddressRoleService;

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [AddressSchema, AddressRoleSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();
		await dataSource.getRepository(Address).insert([
			{ id: 'address-mine', tenantId: 'tenant-1' },
			{ id: 'address-foreign', tenantId: 'tenant-2' },
			{ id: 'address-foreign-removed', tenantId: 'tenant-2', deletedAt: new Date() }
		] as any);

		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(SCOPE.tenantId);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(SCOPE.organizationId);
		service = new AddressRoleService(dataSource.getRepository(AddressRole) as any, {} as any);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	const rolesFiled = async () => {
		const rows = await dataSource.getRepository(AddressRole).find();
		return rows.map(({ addressId, role, isDefault }) => ({ addressId, role, isDefault }));
	};

	it.each(['address-foreign', 'address-foreign-removed'])('refuses %s, and files nothing', async (addressId) => {
		await expect(service.assign(addressId, AddressRoleEnum.BILLING)).rejects.toBeInstanceOf(ForbiddenException);
		expect(await rolesFiled()).toEqual([]);
	});

	it('still gives an address of the tenant a role, and changes the one it has', async () => {
		await service.assign('address-mine', AddressRoleEnum.BILLING);
		await service.assign('address-mine', AddressRoleEnum.BILLING, { isDefault: true });

		expect(await rolesFiled()).toEqual([
			{ addressId: 'address-mine', role: AddressRoleEnum.BILLING, isDefault: true }
		]);
	});
});
