// Must stay first: loads the entity graph before the handler pulls an entity.
import '../../../core/entities/internal';

import { NotFoundException } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { IntegrationEntity } from '@gauzy/contracts';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { RequestContext } from '../../../core/context';
import { AutomationLabelSyncCommand } from '../automation-label.sync.command';
import { AutomationLabelSyncHandler } from './automation-label.sync.handler';

/**
 * A sync writes the tag its map names by the id alone. A tag of another tenant or organization, or of no tenant,
 * soft-deleted or not, is left as it is and the label gets a tag of its own; a tag that is gone is created again under the
 * mapped id.
 */

const TENANT_A = 'd3000000-0000-4000-8000-00000000000a';
const TENANT_B = 'd3000000-0000-4000-8000-00000000000b';
const ORGANIZATION_A = 'd3000000-0000-4000-8000-0000000000a1';
const ORGANIZATION_B = 'd3000000-0000-4000-8000-0000000000b1';
const INTEGRATION = 'd3000000-0000-4000-8000-0000000000c1';

const ROW = {
	own: 'd3000000-0000-4000-8000-0000000001a1',
	retiredOwn: 'd3000000-0000-4000-8000-0000000001a2',
	foreign: 'd3000000-0000-4000-8000-0000000001b1',
	retiredForeign: 'd3000000-0000-4000-8000-0000000001b2',
	tenantless: 'd3000000-0000-4000-8000-0000000001c1',
	elsewhere: 'd3000000-0000-4000-8000-0000000001d1',
	tenantWide: 'd3000000-0000-4000-8000-0000000001d2',
	gone: 'd3000000-0000-4000-8000-0000000001ff'
};

const TagSchema = new EntitySchema<any>({
	name: 'Tag',
	tableName: 'tag',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		name: { type: 'varchar' },
		color: { type: 'varchar', nullable: true },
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

/** What the tag service hands back: the entity itself under TypeORM, a serialized copy of it under MikroORM. */
const READS = [
	{ orm: 'TypeORM', answer: (tag: any) => tag },
	{ orm: 'MikroORM', answer: (tag: any) => ({ ...tag }) }
];

describe.each(READS)('AutomationLabelSyncHandler.execute, the tag a map names ($orm)', ({ answer }) => {
	let dataSource: DataSource;
	let handler: AutomationLabelSyncHandler;
	let findOneByIdString: jest.Mock;

	const tags = () => dataSource.getRepository('Tag');
	const maps = () => dataSource.getRepository('IntegrationMap');
	const stored = (id: string) => tags().findOne({ where: { id }, withDeleted: true });

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [TagSchema, IntegrationMapSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();

		const own = { name: 'Own', organizationId: ORGANIZATION_A, tenantId: TENANT_A };
		const foreign = { name: 'Foreign', organizationId: ORGANIZATION_B, tenantId: TENANT_B };
		await tags().insert({ id: ROW.own, ...own });
		await tags().insert({ id: ROW.retiredOwn, ...own, deletedAt: new Date() });
		await tags().insert({ id: ROW.foreign, ...foreign });
		await tags().insert({ id: ROW.retiredForeign, ...foreign, deletedAt: new Date() });
		await tags().insert({ id: ROW.tenantless, name: 'Tenantless' });
		await tags().insert({ id: ROW.elsewhere, ...own, organizationId: ORGANIZATION_B });
		await tags().insert({ id: ROW.tenantWide, ...own, organizationId: null });
		for (const [sourceId, gauzyId] of Object.entries(ROW)) {
			await dataSource.getRepository('IntegrationMap').insert({
				entity: IntegrationEntity.LABEL,
				sourceId,
				gauzyId,
				integrationId: INTEGRATION,
				organizationId: ORGANIZATION_A,
				tenantId: TENANT_A
			});
		}

		// With no user in context the service reads by the id alone, live rows only.
		findOneByIdString = jest.fn(async (id: string) => {
			const tag = await tags().findOneBy({ id });
			if (!tag) {
				throw new NotFoundException();
			}
			return answer(tag);
		});
		handler = new AutomationLabelSyncHandler(
			tags() as any,
			dataSource.getRepository('IntegrationMap') as any,
			{ findOneByIdString } as any
		);
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	const sync = (sourceId: string) =>
		handler.execute(
			new AutomationLabelSyncCommand(
				{
					entity: { name: 'bug', color: '#d73a4a' },
					sourceId,
					integrationId: INTEGRATION,
					organizationId: ORGANIZATION_A,
					tenantId: TENANT_A
				} as any,
				IntegrationEntity.LABEL
			)
		);

	it.each(['foreign', 'retiredForeign', 'tenantless', 'elsewhere'] as const)(
		'is left as it is when it is not the sync’s own, and the label gets one of its own (%s)',
		async (sourceId) => {
			const before = await stored(ROW[sourceId]);
			const count = await tags().count({ withDeleted: true });

			const tag = await sync(sourceId);
			await sync(sourceId);

			expect(await stored(ROW[sourceId])).toEqual(before);
			expect(tag.id).not.toBe(ROW[sourceId]);
			expect(await stored(tag.id)).toMatchObject({
				name: 'bug',
				organizationId: ORGANIZATION_A,
				tenantId: TENANT_A
			});
			expect(await tags().count({ withDeleted: true })).toBe(count + 1);
			expect(await maps().find({ where: { sourceId } })).toEqual([expect.objectContaining({ gauzyId: tag.id })]);
		}
	);

	it('is left as it is when the service, scoped to the user’s tenant, does not find it', async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_A);
		findOneByIdString.mockRejectedValue(new NotFoundException());
		const before = await stored(ROW.foreign);

		await sync('foreign');

		expect(await stored(ROW.foreign)).toEqual(before);
	});

	it.each(['own', 'tenantWide'] as const)('is updated when it is the tenant’s own (%s)', async (sourceId) => {
		expect(await sync(sourceId)).toMatchObject({ id: ROW[sourceId], name: 'bug' });

		expect(await stored(ROW[sourceId])).toMatchObject({ name: 'bug', color: '#d73a4a', tenantId: TENANT_A });
	});

	it('is created again under the mapped id when it is gone', async () => {
		expect(await sync('gone')).toMatchObject({ id: ROW.gone, name: 'bug' });

		expect(await stored(ROW.gone)).toMatchObject({ name: 'bug', tenantId: TENANT_A });
	});

	it('is written again under the mapped id when the tenant had deleted it', async () => {
		await sync('retiredOwn');

		expect(await stored(ROW.retiredOwn)).toMatchObject({ name: 'bug', tenantId: TENANT_A });
	});
});
