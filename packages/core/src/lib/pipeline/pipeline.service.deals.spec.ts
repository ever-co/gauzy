import '../core/entities/internal';

import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { IDeal } from '@gauzy/contracts';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMEnum } from '../core/utils';
import { PipelineService } from './pipeline.service';

/**
 * The deals of a pipeline are read inside the caller's organization boundary, as the pipelines themselves are: the
 * read built its own query, and one that named no organization answered the deals of every organization of the tenant.
 *
 * The tables are real SQLite ones, with the platform's own setting for a condition that has no value.
 */
const StageSchema = new EntitySchema({
	name: 'PipelineStageSpecRow',
	tableName: 'pipeline_stage_spec_row',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar', nullable: true },
		pipelineId: { type: 'varchar' },
		index: { type: 'int' }
	}
});

const DealSchema = new EntitySchema<IDeal>({
	name: 'DealSpecRow',
	tableName: 'deal_spec_row',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar', nullable: true },
		stageId: { type: 'varchar' }
	},
	relations: {
		stage: { type: 'many-to-one', target: 'PipelineStageSpecRow', joinColumn: { name: 'stageId' } }
	}
});

const PIPELINE = 'pipeline-1';

/** One stage and one deal for each, all filed under the same pipeline id. */
const FILED = [
	{ name: 'mine', tenantId: 'tenant-1', organizationId: 'org-mine' },
	{ name: 'other', tenantId: 'tenant-1', organizationId: 'org-other' },
	{ name: 'tenant-wide', tenantId: 'tenant-1', organizationId: null },
	{ name: 'foreign', tenantId: 'tenant-2', organizationId: 'org-foreign' }
];

describe.each([MultiORMEnum.TypeORM, MultiORMEnum.MikroORM])('PipelineService.getPipelineDeals under %s', (orm) => {
	let dataSource: DataSource;
	let service: PipelineService;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [StageSchema, DealSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();

		for (const [index, { name, tenantId, organizationId }] of FILED.entries()) {
			const scope = { tenantId, organizationId };
			await dataSource
				.getRepository('PipelineStageSpecRow')
				.insert({ id: `stage-${name}`, ...scope, pipelineId: PIPELINE, index });
			await dataSource.getRepository('DealSpecRow').insert({ id: name, ...scope, stageId: `stage-${name}` });
		}
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(() => {
		jest.spyOn(CrudService.prototype as any, 'ormType', 'get').mockReturnValue(orm);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1' } as any);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-mine');
		service = new PipelineService(
			{} as any,
			{} as any,
			dataSource.getRepository('DealSpecRow') as any,
			{} as any,
			{} as any
		);
	});

	afterEach(() => jest.restoreAllMocks());

	const givenTenantAdmin = (isAdmin: boolean) => jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(isAdmin);

	const dealsOf = async (where?: Record<string, unknown>) => {
		const { items, total } = await service.getPipelineDeals(PIPELINE, where as any);
		expect(total).toBe(items.length);
		return items.map(({ id }) => id);
	};

	it('answers the caller’s organization, and the deals filed under none, when no organization is named', async () => {
		givenTenantAdmin(false);

		expect(await dealsOf()).toEqual(['mine', 'tenant-wide']);
	});

	it('answers the organization named when it is the caller’s, as the web app names it', async () => {
		givenTenantAdmin(false);

		expect(await dealsOf({ organizationId: 'org-mine', tenantId: 'tenant-1' })).toEqual(['mine']);
	});

	it('answers nothing of another organization named', async () => {
		givenTenantAdmin(false);

		expect(await dealsOf({ organizationId: 'org-other' })).toEqual([]);
	});

	it('still answers a tenant admin every organization of the tenant, or the one named', async () => {
		givenTenantAdmin(true);

		expect(await dealsOf()).toEqual(['mine', 'other', 'tenant-wide']);
		expect(await dealsOf({ organizationId: 'org-other' })).toEqual(['other']);
	});
});
