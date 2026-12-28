/**
 * The categories and occupations a job search criterion may name, against a real database holding two tenants.
 *
 * The handlers save criteria through raw repositories, past the cross-tenant check of the CRUD base. A criterion could
 * name a category or an occupation of another tenant and be answered with it.
 *
 * The handlers, the ownership check and the SQLite database are real; `@gauzy/core` and the AI plugin drag in the whole
 * entity graph, so stand-ins answer for the rest of them, as in the other suites of this folder.
 */
jest.mock('@gauzy/core', () => {
	const { assertGraphNotForeign } = jest.requireActual('@gauzy/core/src/lib/core/crud/nested-graph-ownership.helper');
	function stub(this: unknown) {
		return new.target ? undefined : () => undefined;
	}
	class TenantOrganizationBaseEntity {
		constructor(input?: object) {
			if (input) Object.assign(this, input);
		}
	}
	const target: Record<string, unknown> = {
		assertGraphNotForeign,
		TenantOrganizationBaseEntity,
		MultiORMEnum: { MikroORM: 'mikro', TypeORM: 'type' },
		RequestContext: {
			currentTenantId: () => 'tenant-a',
			currentOrganizationId: () => 'organization-a',
			currentEmployeeId: () => 'employee-a',
			hasPermission: () => true
		},
		isWithinOrganizationBoundary: () => true
	};

	return new Proxy(target, {
		get: (object, name: string) => (name in object ? object[name] : name === '__esModule' ? true : stub)
	});
});
jest.mock('@gauzy/plugin-integration-ai', () => ({ GauzyAIService: class GauzyAIService {} }));

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { CreateJobPresetCommand } from './commands/create-job-preset.command';
import { SaveEmployeeCriterionCommand } from './commands/save-employee-criterion.command';
import { SavePresetCriterionCommand } from './commands/save-preset-criterion.command';
import { CreateJobPresetHandler } from './commands/handlers/create-job-preset.handler';
import { SaveEmployeeCriterionHandler } from './commands/handlers/save-employee-criterion.handler';
import { SavePresetCriterionHandler } from './commands/handlers/save-preset-criterion.handler';
import { EmployeeUpworkJobsSearchCriterion } from './employee-upwork-jobs-search-criterion.entity';
import { JobPreset } from './job-preset.entity';
import { JobPresetUpworkJobSearchCriterion } from './job-preset-upwork-job-search-criterion.entity';

const SCOPE = { tenantId: 'tenant-a', organizationId: 'organization-a' };

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const scope = { tenantId: text, organizationId: text };
const manyToOne = (target: string, name: string) =>
	({ type: 'many-to-one', target, joinColumn: { name }, createForeignKeyConstraints: false }) as const;

const criterionColumns = { id, ...scope, jobPresetId: text, categoryId: text, occupationId: text, keyword: text };
const criterionRelations = {
	jobPreset: manyToOne('JobPreset', 'jobPresetId'),
	category: manyToOne('JobSearchCategory', 'categoryId'),
	occupation: manyToOne('JobSearchOccupation', 'occupationId')
};

const schemas = [
	new EntitySchema<any>({ name: 'JobSearchCategory', tableName: 'job_search_category', columns: { id, ...scope } }),
	new EntitySchema<any>({
		name: 'JobSearchOccupation',
		tableName: 'job_search_occupation',
		columns: { id, ...scope }
	}),
	new EntitySchema<any>({
		name: 'Employee',
		tableName: 'employee',
		columns: { id: { ...text, primary: true }, ...scope }
	}),
	new EntitySchema<any>({
		name: 'JobPreset',
		target: JobPreset,
		tableName: 'job_preset',
		columns: { id, ...scope, name: text }
	}),
	new EntitySchema<any>({
		name: 'JobPresetUpworkJobSearchCriterion',
		target: JobPresetUpworkJobSearchCriterion,
		tableName: 'job_preset_upwork_job_search_criterion',
		columns: criterionColumns,
		relations: criterionRelations
	}),
	new EntitySchema<any>({
		name: 'EmployeeUpworkJobsSearchCriterion',
		target: EmployeeUpworkJobsSearchCriterion,
		tableName: 'employee_upwork_job_search_criterion',
		columns: { ...criterionColumns, employeeId: text, jobType: text },
		relations: criterionRelations
	})
];

const PRESET_CRITERION = 'JobPresetUpworkJobSearchCriterion';
const EMPLOYEE_CRITERION = 'EmployeeUpworkJobsSearchCriterion';

describe('A job search criterion names only categories and occupations the tenant may use', () => {
	let dataSource: DataSource;
	let preset: any;

	const rows = (target: string) => dataSource.getRepository<any>(target) as any;

	const createPreset = (criterion: object) =>
		new CreateJobPresetHandler(rows('JobPreset'), rows(PRESET_CRITERION), rows('Employee')).execute(
			new CreateJobPresetCommand({ name: 'New', employees: [], jobPresetCriterions: [criterion] } as any)
		);
	const savePresetCriterion = (criterion: object) =>
		new SavePresetCriterionHandler(rows('Employee'), rows(PRESET_CRITERION), rows('JobPreset')).execute(
			new SavePresetCriterionCommand({ ...criterion, jobPresetId: preset.id } as any)
		);
	const saveEmployeeCriterion = (criterion: object) => {
		const ai: any = { replaceEmployeeSearchCriteria: async () => 'disabled' };

		return new SaveEmployeeCriterionHandler(
			rows('Employee'),
			rows(EMPLOYEE_CRITERION),
			ai,
			rows('JobPreset')
		).execute(new SaveEmployeeCriterionCommand({ ...criterion, employeeId: 'employee-a' } as any));
	};

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();
		await rows('Employee').save({ id: 'employee-a', ...SCOPE });
		preset = await rows('JobPreset').save({ ...SCOPE, name: 'Stored' });
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	const references = [
		{ member: 'categoryId', target: 'JobSearchCategory', asObject: false },
		{ member: 'occupationId', target: 'JobSearchOccupation', asObject: false }
	];
	const objects = [
		{ member: 'category', target: 'JobSearchCategory', asObject: true },
		{ member: 'occupation', target: 'JobSearchOccupation', asObject: true }
	];
	const cases = [
		...[...references, ...objects].map((reference) => ({
			...reference,
			name: 'a new preset',
			table: PRESET_CRITERION,
			save: createPreset
		})),
		...[...references, ...objects].map((reference) => ({
			...reference,
			name: 'a preset criterion',
			table: PRESET_CRITERION,
			save: savePresetCriterion
		})),
		...references.map((reference) => ({
			...reference,
			name: 'an employee criterion',
			table: EMPLOYEE_CRITERION,
			save: saveEmployeeCriterion
		}))
	];

	const referenceTo = async (target: string, tenantId: string | null, asObject: boolean) => {
		const row = await rows(target).save({ tenantId });

		return { rowId: row.id, value: asObject ? { id: row.id } : row.id };
	};

	it.each(cases)('refuses $member of another tenant on $name, and saves nothing', async (current) => {
		const { member, target, asObject, table, save } = current;
		const { value } = await referenceTo(target, 'tenant-b', asObject);

		await expect(save({ keyword: 'design', [member]: value })).rejects.toBeInstanceOf(ForbiddenException);

		expect(await rows(table).count()).toBe(0);
		expect(await rows('JobPreset').count()).toBe(1);
	});

	it.each(cases)('saves $member of the own tenant, or of none, on $name', async (current) => {
		const { member, target, asObject, table, save } = current;
		const column = asObject ? `${member}Id` : member;

		for (const tenantId of ['tenant-a', null]) {
			const { rowId, value } = await referenceTo(target, tenantId, asObject);

			await save({ keyword: 'design', [member]: value });

			expect(await rows(table).countBy({ [column]: rowId })).toBe(1);
		}
	});

	it('saves a criterion of words alone', async () => {
		await createPreset({ keyword: 'design' });
		await savePresetCriterion({ keyword: 'writing', categoryId: null });

		expect(await rows(PRESET_CRITERION).countBy({ tenantId: 'tenant-a' })).toBe(2);
	});
});
