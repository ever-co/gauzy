import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MikroORM } from '@mikro-orm/core';
import type { DataSource } from 'typeorm';

/**
 * What the helpdesk adds to a task status, on both ORMs: a copy of an organization's statuses for a new project stores
 * the waiting and closed flags and the customer labels, and the list answers the labels as the object they were given
 * as, never as the text of the column.
 *
 * The real `TaskStatusService` runs over one SQLite file whose tables TypeORM created from the platform's mapping,
 * through its TypeORM repository and through its MikroORM one. Only the caller is stood in for. The raw list of
 * TypeORM on PostgreSQL is covered by `status.service.customer-labels.spec.ts`.
 */
const TIMEOUT = 10 * 60 * 1000;

const TENANT = '50900000-0000-4000-8000-00000000000a';
const ORG = '50900000-0000-4000-8000-0000000000f1';
const USER = '50900000-0000-4000-8000-0000000000e1';

const ORMS = ['typeorm', 'mikro-orm'] as const;
type OrmType = (typeof ORMS)[number];
type Row = Record<string, unknown>;

describe('Task statuses with the helpdesk columns', () => {
	const file = path.join(os.tmpdir(), `gauzy-status-customer-labels-${process.pid}-${Date.now()}.sqlite3`);
	const scope = { tenantId: TENANT, organizationId: ORG };
	const customerLabels = { en: 'Over to you', 'en-GB': 'Your turn, “please”' };
	let dataSource: DataSource;
	let orm: MikroORM;
	let loaded: any;

	/** The service of one request: MikroORM reads and writes through a context of its own. */
	const service = (ormType: OrmType) => {
		const { TaskStatus, TaskStatusService, TypeOrmTaskStatusRepository, MikroOrmTaskStatusRepository } = loaded;
		const statuses = new TaskStatusService(
			new TypeOrmTaskStatusRepository(dataSource.getRepository(TaskStatus)),
			new MikroOrmTaskStatusRepository(orm.em.fork(), TaskStatus),
			undefined
		);
		Object.defineProperty(statuses, 'ormType', { value: ormType });
		return statuses;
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

	const project = async (): Promise<string> => {
		const id = randomUUID();
		await insert('organization_project', { id, name: `project ${id.slice(0, 8)}`, ...scope });
		return id;
	};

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
				const { TaskStatus } = require('../../core/entities/internal');

				const { coreEntities } = require('../../core/entities');
				const { DataSource } = require('typeorm');
				const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
				const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
				const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
				const {
					MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				} = require('@gauzy/config');

				loaded = {
					TaskStatus,
					RequestContext: require('../../core/context/request-context').RequestContext,
					TaskStatusService: require('./status.service').TaskStatusService,
					TypeOrmTaskStatusRepository: require('./repository/type-orm-task-status.repository')
						.TypeOrmTaskStatusRepository,
					MikroOrmTaskStatusRepository: require('./repository/mikro-orm-task-status.repository')
						.MikroOrmTaskStatusRepository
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
		await insert('user', { id: USER, tenantId: TENANT, firstName: 'Ada', lastName: 'Lovelace' });

		// The organization's own statuses, as a database holds them
		await insert('task_status', { id: randomUUID(), name: 'Open', value: 'open', order: 0, isTodo: 1, ...scope });
		await insert('task_status', {
			id: randomUUID(),
			name: 'Awaiting customer',
			value: 'awaiting-customer',
			order: 1,
			isWaiting: 1,
			customerLabels: JSON.stringify(customerLabels),
			...scope
		});
		await insert('task_status', {
			id: randomUUID(),
			name: 'Closed',
			value: 'closed',
			order: 2,
			isDone: 1,
			isClosed: 1,
			...scope
		});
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
	});

	afterEach(() => jest.restoreAllMocks());

	const helpdeskPartOf = (statuses: Row[]) =>
		[...statuses]
			.sort((left, right) => Number(left.order) - Number(right.order))
			.map(({ value, isWaiting, isClosed, customerLabels }) => [value, isWaiting, isClosed, customerLabels]);

	const expected = [
		['open', false, false, null],
		['awaiting-customer', true, false, customerLabels],
		['closed', false, true, null]
	];

	it.each(ORMS)('lists the customer labels as an object, on %s', async (ormType) => {
		const { items, total } = await service(ormType).fetchAll(scope);

		expect(total).toBe(3);
		expect(helpdeskPartOf(items)).toEqual(expected);
	});

	it.each(ORMS)('copies the flags and the labels to a new project, on %s', async (ormType) => {
		const projectId = await project();

		await service(ormType).createBulkStatusesByEntity({ organizationId: ORG, projectId });

		const { items } = await service(ormType).fetchAll({ ...scope, projectId });
		expect(helpdeskPartOf(items)).toEqual(expected);
		// The column holds the labels once encoded, whichever ORM wrote them
		const stored = await dataSource.query(
			`SELECT "customerLabels" FROM "task_status" WHERE "projectId" = ? AND "isWaiting" = 1`,
			[projectId]
		);
		expect(stored).toEqual([{ customerLabels: JSON.stringify(customerLabels) }]);
	});

	it.each(ORMS)('keeps them when another status becomes the default, on %s', async (ormType) => {
		const projectId = await project();
		await service(ormType).createBulkStatusesByEntity({ organizationId: ORG, projectId });
		const { items } = await service(ormType).fetchAll({ ...scope, projectId });
		const waiting = items.find(({ value }) => value === 'awaiting-customer');

		const answered = await service(ormType).markAsDefault(waiting.id, { organizationId: ORG, projectId });

		expect(helpdeskPartOf(answered)).toEqual(expected);
		expect(answered.filter(({ isDefault }) => isDefault).map(({ value }) => value)).toEqual(['awaiting-customer']);
	});
});
