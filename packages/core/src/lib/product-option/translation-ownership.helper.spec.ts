// Loads the entity graph first, as the application does.
import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../core/context/request-context';
import { assertTranslationsOfTenant } from './translation-ownership.helper';

/**
 * The translations of a product, an option or an option group are saved through their repositories as the request
 * states them, so the organization one names is held to the caller's tenant, as its tenant and its parent are.
 */
const OrganizationSchema = new EntitySchema<any>({
	name: 'OrganizationSpecRow',
	tableName: 'organization_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, tenantId: { type: 'varchar', nullable: true } }
});

const OptionSchema = new EntitySchema<any>({
	name: 'OptionSpecRow',
	tableName: 'option_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, tenantId: { type: 'varchar', nullable: true } }
});

const TranslationSchema = new EntitySchema<any>({
	name: 'TranslationSpecRow',
	tableName: 'translation_spec_row',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		referenceId: { type: 'varchar', nullable: true }
	},
	relations: {
		organization: { type: 'many-to-one', target: 'OrganizationSpecRow', joinColumn: { name: 'organizationId' } },
		reference: { type: 'many-to-one', target: 'OptionSpecRow', joinColumn: { name: 'referenceId' } }
	}
});

describe('assertTranslationsOfTenant: the organization a translation names', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [OrganizationSchema, OptionSchema, TranslationSchema],
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		await dataSource.getRepository('OrganizationSpecRow').insert([
			{ id: 'organization-mine', tenantId: 'tenant-1' },
			{ id: 'organization-foreign', tenantId: 'tenant-2' }
		]);
		await dataSource.getRepository('OptionSpecRow').insert({ id: 'option-mine', tenantId: 'tenant-1' });
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	const givenTenant = (tenantId: string | null) =>
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(tenantId as any);

	beforeEach(() => givenTenant('tenant-1'));

	afterEach(() => jest.restoreAllMocks());

	const check = (translation: Record<string, unknown>) =>
		assertTranslationsOfTenant(
			dataSource.getRepository('TranslationSpecRow'),
			[{ reference: { id: 'option-mine' }, ...translation }],
			dataSource.getRepository('OptionSpecRow')
		);

	it.each([
		['the column', { organizationId: 'organization-foreign' }],
		['an object', { organization: { id: 'organization-foreign' } }],
		['a bare id', { organization: 'organization-foreign' }]
	])('refuses an organization of another tenant stated by %s', async (_form, stated) => {
		await expect(check(stated)).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('still accepts an organization of the tenant, and a translation that names none', async () => {
		await expect(check({ organizationId: 'organization-mine' })).resolves.toBeUndefined();
		await expect(check({ organization: { id: 'organization-mine' } })).resolves.toBeUndefined();
		await expect(check({ organizationId: null })).resolves.toBeUndefined();
		await expect(check({})).resolves.toBeUndefined();
	});

	it('checks nothing without a request tenant, as a seed writes', async () => {
		givenTenant(null);

		await expect(check({ organizationId: 'organization-foreign' })).resolves.toBeUndefined();
	});
});
