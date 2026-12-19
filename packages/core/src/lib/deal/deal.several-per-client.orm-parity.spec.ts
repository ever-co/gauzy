import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MikroORM } from '@mikro-orm/core';
import type { DataSource } from 'typeorm';

/**
 * A client can have several deals, on both ORMs.
 *
 * `Deal.client` was a one-to-one relation, which made `deal.clientId` unique: `POST /deals` for a client that already
 * had a deal, and an edit that gave a deal such a client, failed on the database's unique key, also when the first
 * deal was withdrawn.
 *
 * The real `DealService` runs over one SQLite file whose tables TypeORM created from the platform's mapping, through
 * its TypeORM repository and through its MikroORM one. Only the caller is stood in for. The migration that changes an
 * existing database is covered by `deal-client-unique-migration.spec.ts`.
 */
const TIMEOUT = 10 * 60 * 1000;

const TENANT = '7e000000-0000-4000-8000-00000000000a';
const ORG = '7e000000-0000-4000-8000-0000000000f1';
const USER = '7e000000-0000-4000-8000-0000000000e1';
const STAGE = '7e000000-0000-4000-8000-0000000000b1';

const ORMS = ['typeorm', 'mikro-orm'] as const;
type OrmType = (typeof ORMS)[number];
type Row = Record<string, unknown>;

describe('Deals of one client', () => {
	const file = path.join(os.tmpdir(), `gauzy-deals-per-client-${process.pid}-${Date.now()}.sqlite3`);
	const scope = { tenantId: TENANT, organizationId: ORG };
	let dataSource: DataSource;
	let orm: MikroORM;
	let loaded: any;

	/** The service of one request: MikroORM reads and writes through a context of its own. */
	const service = (ormType: OrmType) => {
		const { Deal, DealService, TypeOrmDealRepository, MikroOrmDealRepository } = loaded;
		const deals = new DealService(
			new TypeOrmDealRepository(dataSource.getRepository(Deal)),
			new MikroOrmDealRepository(orm.em.fork(), Deal)
		);
		Object.defineProperty(deals, 'ormType', { value: ormType });
		return deals;
	};

	const insert = async (table: string, row: Row): Promise<void> => {
		const columns = Object.keys(row);
		await dataSource.query(
			`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns
				.map(() => '?')
				.join(', ')})`,
			columns.map((column) => row[column])
		);
	};

	const client = async (): Promise<string> => {
		const id = randomUUID();
		await insert('organization_contact', { id, name: `client ${id.slice(0, 8)}`, ...scope });
		return id;
	};

	const deal = (title: string, clientId?: string) => ({
		title,
		probability: 3,
		stageId: STAGE,
		organizationId: ORG,
		...(clientId ? { clientId } : {})
	});

	const titlesOf = async (clientId: string): Promise<string[]> =>
		(await dataSource.query(`SELECT "title" FROM "deal" WHERE "clientId" = ? ORDER BY "title"`, [clientId])).map(
			(row: { title: string }) => row.title
		);

	beforeAll(async () => {
		const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
		process.env.DB_ORM = 'mikro-orm';
		process.env.DB_TYPE = 'better-sqlite3';

		try {
			await jest.isolateModulesAsync(async () => {
				// MikroORM keeps decorator metadata in a process-wide store; this load's decorators write the
				// mapping under test into an empty one.
				require('@mikro-orm/core').MetadataStorage.clear();

				// Must be first: loads the entity graph before a service pulls an entity.
				const { Deal } = require('../core/entities/internal');

				const { coreEntities } = require('../core/entities');
				const { DataSource } = require('typeorm');
				const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
				const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
				const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
				const {
					MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				} = require('@gauzy/config');

				loaded = {
					Deal,
					RequestContext: require('../core/context/request-context').RequestContext,
					DealService: require('./deal.service').DealService,
					TypeOrmDealRepository: require('./repository/type-orm-deal.repository').TypeOrmDealRepository,
					MikroOrmDealRepository: require('./repository/mikro-orm-deal.repository').MikroOrmDealRepository
				};

				dataSource = new DataSource({
					type: 'better-sqlite3',
					database: file,
					entities: coreEntities,
					synchronize: true,
					logging: false,
					invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				});
				await dataSource.initialize();

				orm = await MikroORM.init({
					driver: BetterSqliteDriver,
					dbName: file,
					entities: coreEntities,
					namingStrategy: EntityCaseNamingStrategy,
					extensions: [SoftDeleteHandler],
					autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});
			});
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}

		await insert('tenant', { id: TENANT, name: 'tenant' });
		await insert('organization', { id: ORG, name: 'organization', tenantId: TENANT, currency: 'EUR' });
		// The caller: an edit stores it as `updatedByUserId`, and both connections enforce foreign keys.
		await insert('user', { id: USER, tenantId: TENANT, firstName: 'Ada', lastName: 'Lovelace' });
		await insert('pipeline', { id: STAGE, name: 'Sales', ...scope });
		await insert('pipeline_stage', { id: STAGE, name: 'Contacted', index: 1, pipelineId: STAGE, ...scope });
	}, TIMEOUT);

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		fs.rmSync(file, { force: true });
	});

	beforeEach(() => {
		const context = loaded.RequestContext;
		jest.spyOn(context, 'currentUser').mockReturnValue({ id: USER, tenantId: TENANT, lastOrganizationId: ORG });
		jest.spyOn(context, 'currentUserId').mockReturnValue(USER);
		jest.spyOn(context, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(context, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(null);
		jest.spyOn(context, 'hasPermission').mockReturnValue(false);
		jest.spyOn(context, 'hasRoles').mockReturnValue(false);
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each(ORMS)('creates a second deal for a client, on %s', async (ormType) => {
		const acme = await client();

		const first = await service(ormType).create(deal('First order', acme));
		const second = await service(ormType).create(deal('Renewal', acme));

		expect(second.id).not.toBe(first.id);
		expect(await titlesOf(acme)).toEqual(['First order', 'Renewal']);
	});

	it.each(ORMS)('gives a deal the client of another deal in an edit, on %s', async (ormType) => {
		const acme = await client();
		await service(ormType).create(deal('First order', acme));
		const unassigned = await service(ormType).create(deal('Upsell'));

		await service(ormType).update(unassigned.id, { clientId: acme });

		expect(await titlesOf(acme)).toEqual(['First order', 'Upsell']);
	});

	it.each(ORMS)('creates a deal for a client whose earlier deal was withdrawn, on %s', async (ormType) => {
		const acme = await client();
		const first = await service(ormType).create(deal('Withdrawn', acme));
		await dataSource.query(`UPDATE "deal" SET "deletedAt" = '2026-01-02 00:00:00.000' WHERE "id" = ?`, [first.id]);

		await service(ormType).create(deal('Second try', acme));

		expect(await titlesOf(acme)).toEqual(['Second try', 'Withdrawn']);
	});

	it.each(ORMS)('reads each deal with its client, on %s', async (ormType) => {
		const acme = await client();
		await service(ormType).create(deal('First order', acme));
		await service(ormType).create(deal('Renewal', acme));

		const { items } = await service(ormType).findAll({ where: { clientId: acme }, relations: { client: true } });

		expect(items.map((it: any) => [it.title, it.clientId, it.client?.id]).sort()).toEqual([
			['First order', acme, acme],
			['Renewal', acme, acme]
		]);
	});

	it('removes every deal of a client with the client, and no other deal', async () => {
		const [acme, globex] = [await client(), await client()];
		await insert('deal', { id: randomUUID(), ...deal('First order', acme), tenantId: TENANT });
		await insert('deal', { id: randomUUID(), ...deal('Renewal', acme), tenantId: TENANT });
		await insert('deal', { id: randomUUID(), ...deal('Pilot', globex), tenantId: TENANT });

		await dataSource.query(`DELETE FROM "organization_contact" WHERE "id" = ?`, [acme]);

		expect(await titlesOf(acme)).toEqual([]);
		expect(await titlesOf(globex)).toEqual(['Pilot']);
	});

	it('maps the plain index the migration creates, and no unique key on the client', () => {
		const metadata = dataSource.getMetadata(loaded.Deal);
		const onClient = (it: { columns: Array<{ propertyName: string }> }) =>
			it.columns.map(({ propertyName }) => propertyName).join() === 'clientId';

		expect(metadata.uniques.filter(onClient)).toEqual([]);
		expect(metadata.indices.filter(onClient).map(({ name, isUnique }) => [name, !!isUnique])).toEqual([
			['IDX_1ae3abc0ae1dcf6c13f49b62b5', false]
		]);
	});
});
