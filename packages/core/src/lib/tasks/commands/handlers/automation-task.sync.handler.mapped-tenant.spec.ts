// Must stay first: loads the entity graph before the handler pulls an entity.
import '../../../core/entities/internal';

import { NotFoundException } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { IntegrationEntity } from '@gauzy/contracts';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { RequestContext } from '../../../core/context';
import { AutomationTaskSyncCommand } from '../automation-task.sync.command';
import { AutomationTaskSyncHandler } from './automation-task.sync.handler';

/**
 * A sync writes the task its map names by the id alone. A task of another tenant or organization, soft-deleted or not, is
 * left as it is and the issue gets a task of its own; a task that is gone is created again under the mapped id.
 */

const TENANT_A = 'd2000000-0000-4000-8000-00000000000a';
const TENANT_B = 'd2000000-0000-4000-8000-00000000000b';
const ORGANIZATION_A = 'd2000000-0000-4000-8000-0000000000a1';
const ORGANIZATION_B = 'd2000000-0000-4000-8000-0000000000b1';
const PROJECT_A = 'd2000000-0000-4000-8000-0000000000a2';
const INTEGRATION = 'd2000000-0000-4000-8000-0000000000c1';

const ROW = {
	own: 'd2000000-0000-4000-8000-0000000001a1',
	retiredOwn: 'd2000000-0000-4000-8000-0000000001a2',
	foreign: 'd2000000-0000-4000-8000-0000000001b1',
	retiredForeign: 'd2000000-0000-4000-8000-0000000001b2',
	tenantless: 'd2000000-0000-4000-8000-0000000001c1',
	elsewhere: 'd2000000-0000-4000-8000-0000000001d1',
	tenantWide: 'd2000000-0000-4000-8000-0000000001d2',
	gone: 'd2000000-0000-4000-8000-0000000001ff'
};

const TaskSchema = new EntitySchema<any>({
	name: 'Task',
	tableName: 'task',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		title: { type: 'varchar' },
		description: { type: 'varchar', nullable: true },
		number: { type: 'integer', nullable: true },
		projectId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		tenantId: { type: 'varchar', nullable: true },
		deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
	}
});

const IntegrationMapSchema = new EntitySchema<any>({
	name: 'IntegrationMap',
	tableName: 'integration_map',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		entity: { type: 'varchar' },
		sourceId: { type: 'varchar' },
		gauzyId: { type: 'varchar' },
		integrationId: { type: 'varchar' },
		organizationId: { type: 'varchar', nullable: true },
		tenantId: { type: 'varchar', nullable: true }
	}
});

/** What the task service hands back: the entity itself under TypeORM, a serialized copy of it under MikroORM. */
const READS = [
	{ orm: 'TypeORM', answer: (task: any) => task },
	{ orm: 'MikroORM', answer: (task: any) => ({ ...task }) }
];

describe.each(READS)('AutomationTaskSyncHandler.execute, the task a map names ($orm)', ({ answer }) => {
	let dataSource: DataSource;
	let handler: AutomationTaskSyncHandler;
	let findOneByIdString: jest.Mock;

	const tasks = () => dataSource.getRepository('Task');
	const maps = () => dataSource.getRepository('IntegrationMap');
	const stored = (id: string) => tasks().findOne({ where: { id }, withDeleted: true });

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [TaskSchema, IntegrationMapSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();

		const own = { title: 'Own', organizationId: ORGANIZATION_A, projectId: PROJECT_A, tenantId: TENANT_A };
		const foreign = { title: 'Foreign', organizationId: ORGANIZATION_B, tenantId: TENANT_B };
		await tasks().insert({ id: ROW.own, ...own });
		await tasks().insert({ id: ROW.retiredOwn, ...own, deletedAt: new Date() });
		await tasks().insert({ id: ROW.foreign, ...foreign });
		await tasks().insert({ id: ROW.retiredForeign, ...foreign, deletedAt: new Date() });
		await tasks().insert({ id: ROW.tenantless, title: 'Tenantless' });
		await tasks().insert({ id: ROW.elsewhere, ...own, organizationId: ORGANIZATION_B });
		await tasks().insert({ id: ROW.tenantWide, ...own, organizationId: null });
		for (const [sourceId, gauzyId] of Object.entries(ROW)) {
			await dataSource.getRepository('IntegrationMap').insert({
				entity: IntegrationEntity.ISSUE,
				sourceId,
				gauzyId,
				integrationId: INTEGRATION,
				organizationId: ORGANIZATION_A,
				tenantId: TENANT_A
			});
		}

		// With no user in context the service reads by the id alone, live rows only.
		findOneByIdString = jest.fn(async (id: string) => {
			const task = await tasks().findOneBy({ id });
			if (!task) {
				throw new NotFoundException();
			}
			return answer({ ...task, members: [] });
		});
		handler = new AutomationTaskSyncHandler(
			tasks() as any,
			{ findOneBy: jest.fn(async () => null) } as any,
			dataSource.getRepository('IntegrationMap') as any,
			{ publish: jest.fn() } as any,
			{ findOneByIdString, getMaxTaskNumberByProject: jest.fn(async () => 4) } as any,
			{ logActivity: jest.fn() } as any,
			{} as any,
			{} as any
		);
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	const sync = (sourceId: string) =>
		handler.execute(
			new AutomationTaskSyncCommand(
				{
					entity: {
						title: 'From the issue',
						description: '<p>Steps</p>',
						status: 'open',
						projectId: PROJECT_A,
						organizationId: ORGANIZATION_A,
						tenantId: TENANT_A,
						tags: []
					},
					sourceId,
					integrationId: INTEGRATION,
					organizationId: ORGANIZATION_A,
					tenantId: TENANT_A
				} as any,
				IntegrationEntity.ISSUE
			)
		);

	it.each(['foreign', 'retiredForeign', 'tenantless', 'elsewhere'] as const)(
		'is left as it is when it is not the sync’s own, and the issue gets one of its own (%s)',
		async (sourceId) => {
			const before = await stored(ROW[sourceId]);
			const count = await tasks().count({ withDeleted: true });

			const map = await sync(sourceId);
			await sync(sourceId);

			expect(await stored(ROW[sourceId])).toEqual(before);
			expect(map.gauzyId).not.toBe(ROW[sourceId]);
			expect(await stored(map.gauzyId)).toMatchObject({
				title: 'From the issue',
				organizationId: ORGANIZATION_A,
				tenantId: TENANT_A
			});
			expect(await tasks().count({ withDeleted: true })).toBe(count + 1);
			expect(await maps().find({ where: { sourceId } })).toEqual([
				expect.objectContaining({ id: map.id, gauzyId: map.gauzyId })
			]);
		}
	);

	it('is left as it is when the service, scoped to the user’s tenant, does not find it', async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_A);
		findOneByIdString.mockRejectedValue(new NotFoundException());
		const before = await stored(ROW.foreign);

		await sync('foreign');

		expect(await stored(ROW.foreign)).toEqual(before);
	});

	it('is created once for an issue that has none, and kept for its later events', async () => {
		const count = await tasks().count({ withDeleted: true });

		const created = await sync('new');
		const again = await sync('new');

		expect(created).toMatchObject({ sourceId: 'new', tenantId: TENANT_A });
		expect(again.gauzyId).toBe(created.gauzyId);
		expect(await tasks().count({ withDeleted: true })).toBe(count + 1);
	});

	it.each(['own', 'tenantWide'] as const)('is updated when it is the tenant’s own (%s)', async (sourceId) => {
		await sync(sourceId);

		expect(await stored(ROW[sourceId])).toMatchObject({ title: 'From the issue', tenantId: TENANT_A });
	});

	it('is created again under the mapped id when it is gone', async () => {
		await sync('gone');

		expect(await stored(ROW.gone)).toMatchObject({ title: 'From the issue', number: 5, tenantId: TENANT_A });
	});

	it('is written again under the mapped id when the tenant had deleted it', async () => {
		await sync('retiredOwn');

		expect(await stored(ROW.retiredOwn)).toMatchObject({ title: 'From the issue', number: 5, tenantId: TENANT_A });
	});
});
