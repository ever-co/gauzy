// Must stay first: loads the entity graph before the service pulls an entity.
import '../core/entities/internal';

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { IntegrationEntity } from '@gauzy/contracts';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud';
import { MultiORMEnum } from '../core/utils';
import { IntegrationMapService } from './integration-map.service';

/**
 * A webhook and a background sync have no user, so the task, tag or project a map names is read by its id alone. The
 * map itself is held to its own tenant when it is read.
 */

const TENANT_A = 'd1000000-0000-4000-8000-00000000000a';
const TENANT_B = 'd1000000-0000-4000-8000-00000000000b';
const INTEGRATION = 'd1000000-0000-4000-8000-0000000000c1';

const ROW = {
	own: 'd1000000-0000-4000-8000-0000000001a1',
	foreign: 'd1000000-0000-4000-8000-0000000001b1',
	retiredForeign: 'd1000000-0000-4000-8000-0000000001b2',
	missing: 'd1000000-0000-4000-8000-0000000001ff'
};

const IntegrationMapSchema = new EntitySchema<any>({
	name: 'IntegrationMap',
	tableName: 'integration_map',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		entity: { type: 'varchar' },
		sourceId: { type: 'varchar' },
		gauzyId: { type: 'varchar' },
		integrationId: { type: 'varchar' },
		tenantId: { type: 'varchar', nullable: true }
	}
});

const mappedSchema = (name: string, tableName: string) =>
	new EntitySchema<any>({
		name,
		tableName,
		columns: {
			id: { primary: true, type: 'varchar' },
			tenantId: { type: 'varchar', nullable: true },
			deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
		}
	});

const MAPPED = [
	{ entity: IntegrationEntity.ISSUE, name: 'Task' },
	{ entity: IntegrationEntity.TASK, name: 'Task' },
	{ entity: IntegrationEntity.LABEL, name: 'Tag' },
	{ entity: IntegrationEntity.PROJECT, name: 'OrganizationProject' }
];

describe('IntegrationMapService.findOneByWhereOptions', () => {
	let dataSource: DataSource;
	let service: IntegrationMapService;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [
				IntegrationMapSchema,
				mappedSchema('Task', 'task'),
				mappedSchema('Tag', 'tag'),
				mappedSchema('OrganizationProject', 'organization_project')
			],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();

		for (const name of ['Task', 'Tag', 'OrganizationProject']) {
			await dataSource.getRepository(name).insert([
				{ id: ROW.own, tenantId: TENANT_A },
				{ id: ROW.foreign, tenantId: TENANT_B },
				{ id: ROW.retiredForeign, tenantId: TENANT_B, deletedAt: new Date() }
			]);
		}
		for (const { entity } of MAPPED) {
			for (const [sourceId, gauzyId] of Object.entries(ROW)) {
				await dataSource
					.getRepository('IntegrationMap')
					.insert({ entity, sourceId, gauzyId, integrationId: INTEGRATION, tenantId: TENANT_A });
			}
		}
	});

	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		service = new IntegrationMapService(dataSource.getRepository('IntegrationMap') as any, {} as any);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
	});

	const find = (entity: IntegrationEntity, sourceId: string) =>
		service.findOneByWhereOptions({ entity, sourceId, integrationId: INTEGRATION, tenantId: TENANT_A });

	describe.each(MAPPED)('a map of kind $entity, with no user in context', ({ entity }) => {
		it.each(['foreign', 'retiredForeign'])('is refused when it names a row of another tenant (%s)', async (sourceId) => {
			await expect(find(entity, sourceId)).rejects.toBeInstanceOf(ForbiddenException);
		});

		it('is returned when it names a row of its own tenant', async () => {
			expect(await find(entity, 'own')).toMatchObject({ gauzyId: ROW.own });
		});

		it('is returned when the row it names is gone, so the sync can re-create it', async () => {
			expect(await find(entity, 'missing')).toMatchObject({ gauzyId: ROW.missing });
		});
	});

	it('still answers "not found" for a source that is not mapped', async () => {
		await expect(find(IntegrationEntity.ISSUE, 'unknown')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('leaves the check to the service of the mapped row when a user is in context', async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_A);
		const getMetadata = jest.spyOn(dataSource, 'getMetadata');
		getMetadata.mockClear();

		expect(await find(IntegrationEntity.ISSUE, 'foreign')).toMatchObject({ gauzyId: ROW.foreign });
		expect(getMetadata).not.toHaveBeenCalledWith('task');
	});
});
