// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../entities/internal';

import { EntitySchema, MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntityMetadata, Table } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { coreEntities } from '../entities';
import { Organization, UserOrganization } from '../entities/internal';
import { RequestContext } from '../context';
import { MikroOrmBaseEntityRepository } from '../repository/mikro-orm-base-entity.repository';
import { MultiORMEnum } from '../utils';
import { CrudService } from './crud.service';

const TIMEOUT = 5 * 60 * 1000;
const TENANT = '4e000000-0000-4000-8000-0000000000a1';
const ORGANIZATION = '4e000000-0000-4000-8000-0000000000b1';
const USER = '4e000000-0000-4000-8000-0000000000c1';
const MEMBERSHIP = '4e000000-0000-4000-8000-0000000000d1';
const PAYMENT = '4e000000-0000-4000-8000-0000000000e1';
const SOCIAL_ACCOUNT = '4e000000-0000-4000-8000-0000000000f1';

const { ORG_PAYMENT_VIEW, ORG_USERS_VIEW } = PermissionsEnum;

class Organizations extends CrudService<Organization> {}
class Memberships extends CrudService<UserOrganization> {}

type Conditions = Record<string, unknown>;

/**
 * A relation the caller may load only with a permission is not theirs to filter or sort by without it either: the rows
 * such a condition keeps tell what the relation holds.
 */
describe('conditions through a relation that asks for a permission', () => {
	let dataSource: DataSource;
	let organizations: Organizations;
	let memberships: Memberships;
	let granted: PermissionsEnum[];
	let request: { query?: unknown; body?: unknown };

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables these reads join exist, so the keys that point at the others are not checked
		await dataSource.query('PRAGMA foreign_keys = OFF');
		const queryRunner = dataSource.createQueryRunner();
		for (const name of [
			'Tenant',
			'Organization',
			'User',
			'UserOrganization',
			'SocialAccount',
			'Payment',
			'ImageAsset'
		]) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), dataSource.driver));
		}

		const tenantId = TENANT;
		const organizationId = ORGANIZATION;
		await dataSource.getRepository('Tenant').insert({ id: TENANT, name: 'Own' });
		await dataSource.getRepository('Organization').insert({
			id: ORGANIZATION,
			tenantId,
			name: 'Own',
			currency: 'EUR',
			defaultValueDateType: 'TODAY'
		});
		await dataSource.getRepository('User').insert({ id: USER, tenantId, email: 'marie@example.com' });
		await dataSource.getRepository('UserOrganization').insert({
			id: MEMBERSHIP,
			tenantId,
			organizationId,
			userId: USER
		});
		await dataSource.getRepository('Payment').insert({
			id: PAYMENT,
			tenantId,
			organizationId,
			amount: 4200,
			currency: 'EUR'
		});
		await dataSource.getRepository('SocialAccount').insert({
			id: SOCIAL_ACCOUNT,
			tenantId,
			userId: USER,
			provider: 'github',
			providerAccountId: 'account-of-marie',
			email: 'marie@example.com'
		});

		organizations = new Organizations(dataSource.getRepository(Organization), {} as never);
		memberships = new Memberships(dataSource.getRepository(UserOrganization), {} as never);
	}, TIMEOUT);

	afterAll(() => dataSource?.destroy());

	beforeEach(() => {
		granted = [];
		request = {};
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({ _req: {} } as never);
		jest.spyOn(RequestContext, 'currentRequest').mockImplementation(() => request as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => granted.includes(permission));
	});

	afterEach(() => jest.restoreAllMocks());

	/** The read a list route makes of the options in its query string. */
	function listOrganizations(options: Conditions) {
		request = { query: options };
		return organizations.findAll(options as never);
	}

	function listMemberships(options: Conditions) {
		request = { query: options };
		return memberships.findAll(options as never);
	}

	const PAYMENT_CONDITIONS: [string, Conditions][] = [
		['a nested filter', { where: { payments: { amount: 4200 } } }],
		['a filter in one of several alternatives', { where: [{ name: 'Other' }, { payments: { amount: 4200 } }] }],
		['a nested sort', { order: { payments: { amount: 'ASC' } } }],
		['a nested sort in lower case', { order: { payments: { amount: 'desc' } } }]
	];

	it.each(PAYMENT_CONDITIONS)(
		'refuses %s without the permission, like the relation itself',
		async (_label, options) => {
			const relationRefused = await listOrganizations({ relations: { payments: true } }).catch((error) => error);
			const conditionRefused = await listOrganizations(options).catch((error) => error);

			expect(relationRefused).toBeInstanceOf(ForbiddenException);
			expect(conditionRefused).toBeInstanceOf(ForbiddenException);
			expect(conditionRefused.message).toBe(relationRefused.message);
		}
	);

	it.each(PAYMENT_CONDITIONS)('answers %s to a caller with the permission', async (_label, options) => {
		granted = [ORG_PAYMENT_VIEW];

		const { items } = await listOrganizations(options);

		expect(items.map(({ id }) => id)).toEqual([ORGANIZATION]);
	});

	it.each<[string, Conditions]>([
		['one flat key', { where: { 'payments.amount': 4200 } }],
		['a flat sort key', { order: { 'payments.amount': 'ASC' } }],
		['an operator', { where: { $or: [{ payments: { amount: { $gt: 4000 } } }] } }],
		['an operator on the relation', { where: { payments: { $some: { amount: 4200 } } } }]
	])('refuses the relation named in %s', async (_label, options) => {
		await expect(listOrganizations(options)).rejects.toThrow(ForbiddenException);
	});

	it('refuses the query string a count route hands over as the filter', async () => {
		const where = { payments: { amount: 4200 } };
		request = { query: where };

		await expect(organizations.countBy(where as never)).rejects.toThrow(ForbiddenException);
	});

	it.each<[string, (options: Conditions) => unknown]>([
		['the legacy data parameter', (options) => ({ query: { data: JSON.stringify({ findInput: options.where }) } })],
		['the body', (options) => ({ body: options })]
	])('refuses the relation named in %s', async (_label, requestOf) => {
		const options = { where: { payments: { amount: 4200 } } };
		request = requestOf(options) as never;

		await expect(organizations.findAll(options as never)).rejects.toThrow(ForbiddenException);
	});

	it('refuses the relation when the route puts the filter of the caller under another one', async () => {
		const where = { socialAccounts: { providerAccountId: 'account-of-marie' } };
		request = { query: { where } };

		await expect(memberships.findAll({ where: { user: where } } as never)).rejects.toThrow(ForbiddenException);
	});

	it('asks for the permission of a relation that is gated only where another row leads to it', async () => {
		const options = { where: { user: { socialAccounts: { providerAccountId: 'account-of-marie' } } } };
		await expect(listMemberships(options)).rejects.toThrow(ForbiddenException);

		granted = [ORG_USERS_VIEW];
		const { items } = await listMemberships(options);

		expect(items.map(({ id }) => id)).toEqual([MEMBERSHIP]);
	});

	it('keeps filters and sorts through the other relations open', async () => {
		const { items } = await listMemberships({
			where: { user: { email: 'marie@example.com' } },
			order: { user: { email: 'ASC' } }
		});

		expect(items.map(({ id }) => id)).toEqual([MEMBERSHIP]);
	});

	it('keeps answering a select through the relation, which loads nothing of it', async () => {
		const { items } = await listOrganizations({ select: { id: true, payments: { amount: true } } });

		expect(items).toEqual([expect.objectContaining({ id: ORGANIZATION })]);
		expect(items[0]).not.toHaveProperty('payments');
	});

	it('keeps a condition the server builds, whatever the caller filters on', async () => {
		request = { query: { where: { name: 'Own' } } };

		const { items } = await organizations.findAll({ where: { name: 'Own', payments: { amount: 4200 } } } as never);

		expect(items.map(({ id }) => id)).toEqual([ORGANIZATION]);
	});

	describe('under MikroORM', () => {
		class StoredPayment {
			id!: string;
			amount?: number;
			organization?: unknown;
		}
		class StoredOrganization {
			id!: string;
			payments?: unknown;
		}
		const schemas = [
			new EntitySchema<StoredPayment>({
				class: StoredPayment,
				tableName: 'stored_payment',
				properties: {
					id: { type: 'string', primary: true },
					amount: { type: 'number', nullable: true },
					organization: { kind: 'm:1', entity: () => StoredOrganization, nullable: true } as never
				}
			}),
			new EntitySchema<StoredOrganization>({
				class: StoredOrganization,
				tableName: 'stored_organization',
				properties: {
					id: { type: 'string', primary: true },
					payments: { kind: '1:m', entity: () => StoredPayment, mappedBy: 'organization' } as never
				}
			})
		];
		let orm: MikroORM;
		let stored: Organizations;

		beforeAll(async () => {
			orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: ':memory:',
				entities: schemas,
				entityRepository: MikroOrmBaseEntityRepository,
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
			await orm.schema.createSchema();
			const em = orm.em.fork();
			em.create(StoredPayment, {
				id: PAYMENT,
				amount: 4200,
				organization: em.create(StoredOrganization, { id: ORGANIZATION })
			});
			await em.flush();
		}, TIMEOUT);

		afterAll(() => orm?.close(true));

		beforeEach(() => {
			const metadata: EntityMetadata = dataSource.getMetadata(Organization);
			stored = new Organizations({ metadata } as never, orm.em.fork().getRepository(StoredOrganization) as never);
			Object.defineProperty(stored, 'ormType', { value: MultiORMEnum.MikroORM });
		});

		const FILTERS: [string, Conditions][] = [
			['a filter', { where: { payments: { amount: 4200 } } }],
			['a filter with an operator', { where: { payments: { amount: { $gt: 4000 } } } }],
			['a filter in one of several alternatives', { where: { $or: [{ payments: { amount: 4200 } }] } }]
		];

		it.each<[string, Conditions]>([...FILTERS, ['a sort', { order: { payments: { amount: 'ASC' } } }]])(
			'refuses %s without the permission',
			async (_label, options) => {
				request = { query: options };

				await expect(stored.findAll(options as never)).rejects.toThrow(ForbiddenException);
			}
		);

		it.each(FILTERS)('answers %s to a caller with the permission', async (_label, options) => {
			granted = [ORG_PAYMENT_VIEW];
			request = { query: options };

			const { items } = await stored.findAll(options as never);

			expect(items.map(({ id }) => id)).toEqual([ORGANIZATION]);
		});

		it('keeps answering a select through the relation, which loads nothing of it', async () => {
			const options = { select: { id: true, payments: { amount: true } } };
			request = { query: options };

			const { items } = await stored.findAll(options as never);

			expect(items).toEqual([{ id: ORGANIZATION }]);
		});
	});
});
