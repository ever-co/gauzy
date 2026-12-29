// Loads the entity graph first, as the application does.
import { OrganizationContact } from '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../core/context/request-context';
import { CrudService } from '../core/crud/crud.service';
import { ContactStatus, PartyKind } from '../core/enums/kernel-extension.enums';
import { MultiORMEnum } from '../core/utils';
import { ContactBuyer } from './contact-buyer.entity';
import { ContactBuyerService } from './contact-buyer.service';

/**
 * A buyer's membership is written through the transaction's manager, so the user it names as the one who invited them
 * is held to the caller's tenant before the write, as the account and the buyer are.
 *
 * The tables are real SQLite ones and the CRUD base is the real one.
 */
const SCOPE = { tenantId: 'tenant-1', organizationId: 'organization-1' };

const ContactSchema = new EntitySchema<any>({
	name: 'OrganizationContact',
	target: OrganizationContact,
	tableName: 'organization_contact',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar' },
		partyKind: { type: 'varchar' },
		status: { type: 'varchar', nullable: true }
	}
});

const UserSchema = new EntitySchema<any>({
	name: 'UserSpecRow',
	tableName: 'user_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, tenantId: { type: 'varchar', nullable: true } }
});

const ContactBuyerSchema = new EntitySchema<any>({
	name: 'ContactBuyer',
	target: ContactBuyer,
	tableName: 'contact_buyer',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar' },
		companyCustomerId: { type: 'varchar' },
		buyerCustomerId: { type: 'varchar' },
		role: { type: 'varchar' },
		assignedAt: { type: 'datetime', nullable: true },
		invitedByUserId: { type: 'varchar', nullable: true },
		isActive: { type: 'boolean', default: true },
		isArchived: { type: 'boolean', default: false }
	},
	relations: {
		invitedByUser: { type: 'many-to-one', target: 'UserSpecRow', joinColumn: { name: 'invitedByUserId' } }
	}
});

describe('ContactBuyerService.addBuyer: who may be named as the inviter', () => {
	let dataSource: DataSource;
	let service: ContactBuyerService;

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [ContactSchema, UserSchema, ContactBuyerSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();
		await dataSource.getRepository(OrganizationContact).insert([
			{ id: 'company', ...SCOPE, partyKind: PartyKind.COMPANY, status: ContactStatus.ACTIVE },
			{ id: 'buyer', ...SCOPE, partyKind: PartyKind.INDIVIDUAL, status: ContactStatus.ACTIVE }
		] as any);
		await dataSource.getRepository('UserSpecRow').insert([
			{ id: 'user-mine', tenantId: 'tenant-1' },
			{ id: 'user-foreign', tenantId: 'tenant-2' }
		]);

		jest.spyOn(CrudService.prototype as any, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(SCOPE.tenantId);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(SCOPE.organizationId);

		service = new ContactBuyerService(dataSource.getRepository(ContactBuyer) as any, {} as any);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	const membership = { companyCustomerId: 'company', buyerCustomerId: 'buyer' };
	const invitersStored = async () => {
		const rows = await dataSource.getRepository(ContactBuyer).find();
		return rows.map(({ invitedByUserId }) => invitedByUserId);
	};

	it('refuses a user of another tenant, and stores no membership', async () => {
		const added = service.addBuyer({ ...membership, invitedByUserId: 'user-foreign' });

		await expect(added).rejects.toBeInstanceOf(ForbiddenException);
		expect(await invitersStored()).toEqual([]);
	});

	it('still records a user of the tenant', async () => {
		await service.addBuyer({ ...membership, invitedByUserId: 'user-mine' });

		expect(await invitersStored()).toEqual(['user-mine']);
	});

	it('still adds a buyer nobody is named for', async () => {
		await service.addBuyer(membership);

		expect(await invitersStored()).toEqual([null]);
	});
});
