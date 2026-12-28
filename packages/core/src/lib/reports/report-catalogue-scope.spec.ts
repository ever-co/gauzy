import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { FindOptionsRelations } from 'typeorm';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud';
import { relationGraphOf } from '../core/testing/relation-graph';
import { MultiORMEnum } from '../core/utils';
import { Report } from './report.entity';
import { ReportCategoryService } from './report-category.service';
import { ReportService } from './report.service';

const TENANT = 'tenant-acme';
const ORGANIZATION = 'org-acme-west';

const OWN_SWITCH = {
	id: 'switch-own',
	tenantId: TENANT,
	organizationId: ORGANIZATION,
	isEnabled: true,
	isActive: true,
	isArchived: false
};
const FOREIGN_SWITCH = { ...OWN_SWITCH, id: 'switch-foreign', tenantId: 'tenant-globex', organizationId: 'org-globex' };

/** Every way out of the catalogue a report offers, on its own and through its category. */
const WAYS_OUT_OF_A_REPORT = [
	'reportOrganizations',
	'reportOrganizations.organization',
	'createdByUser',
	'category.createdByUser',
	'category.reports.reportOrganizations',
	'category.reports.reportOrganizations.organization',
	'category.reports.reportOrganizations.tenant',
	'category.reports.updatedByUser'
];
const WAYS_OUT_OF_A_CATEGORY = [
	'createdByUser',
	'reports.reportOrganizations',
	'reports.reportOrganizations.organization',
	'reports.reportOrganizations.createdByUser',
	'reports.deletedByUser'
];

/** A dotted path in the nested object form the ORM takes. */
function asObject(path: string): Record<string, unknown> {
	const [head, ...rest] = path.split('.');
	const nested = rest.length > 0 ? asObject(rest.join('.')) : true;
	return { [head]: nested };
}

function typeOrmReports(repository: Record<string, unknown> = {}) {
	const loaded: Array<FindOptionsRelations<Report> | undefined> = [];
	const qb: Record<string, jest.Mock> = {};
	qb.setFindOptions = jest.fn((options: { relations?: FindOptionsRelations<Report> }) => {
		loaded.push(options.relations);
		return qb;
	});
	qb.leftJoinAndSelect = jest.fn(() => qb);
	qb.getManyAndCount = jest.fn(async () => [[{ id: 'time-activity', reportOrganizations: [OWN_SWITCH] }], 1]);
	const service = new ReportService({ createQueryBuilder: () => qb, ...repository } as never, {} as never, {} as never);
	return { service, loaded };
}

/** The rows as MikroORM serializes them: the category's reports are the instances the read itself populated. */
function mikroOrmReports() {
	const switches = [OWN_SWITCH, FOREIGN_SWITCH];
	const row = {
		id: 'time-activity',
		reportOrganizations: switches,
		category: { id: 'time-tracking', reports: [{ id: 'time-activity', reportOrganizations: switches }] }
	};
	const findAndCount = jest.fn(async (_where: unknown, _options: { populate: string[] }) => [
		[structuredClone(row)],
		1
	]);
	jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
	jest.spyOn(CrudService.prototype as any, 'serialize').mockImplementation((entity: unknown) => entity);
	const service = new ReportService({} as never, { findAndCount } as never, {} as never);
	return { service, findAndCount };
}

function categories() {
	const read = jest.spyOn(CrudService.prototype, 'findAll').mockResolvedValue({ items: [], total: 0 } as never);
	return { service: new ReportCategoryService({} as never, {} as never), read };
}

describe('the report catalogue belongs to no tenant, so a read never leaves it', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(console, 'time').mockImplementation();
		jest.spyOn(console, 'timeEnd').mockImplementation();
	});

	afterEach(() => jest.restoreAllMocks());

	it.each(WAYS_OUT_OF_A_REPORT)(
		'answers the reports, and not a refusal, to a request that names %s',
		async (relation: string) => {
			// The entity as the check on requested relations sees it, inside a request
			jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as never);
			const { service, loaded } = typeOrmReports({ metadata: relationGraphOf(Report) });

			const answer = await service.findAllReports({ organizationId: ORGANIZATION, relations: [relation] });

			expect(answer.items).toEqual([expect.objectContaining({ id: 'time-activity' })]);
			expect(JSON.stringify(loaded)).not.toMatch(/reportOrganizations|ByUser/);
		}
	);

	describe('reports', () => {
		it.each(WAYS_OUT_OF_A_REPORT)('loads nothing through `%s`', async (path) => {
			const { service, loaded } = typeOrmReports();

			await service.findAllReports({ organizationId: ORGANIZATION, relations: ['category', path] });
			await service.findAllReports({ organizationId: ORGANIZATION, relations: `category,${path}` });
			await service.findAllReports({ organizationId: ORGANIZATION, relations: asObject(path) });

			expect(JSON.stringify(loaded)).not.toMatch(/reportOrganizations|ByUser/);
			expect(loaded[0]?.category).toBeTruthy();
		});

		it('still loads the category, and the reports filed under it', async () => {
			const { service, loaded } = typeOrmReports();

			await service.findAllReports({ organizationId: ORGANIZATION, relations: ['category'] });
			await service.findAllReports({ organizationId: ORGANIZATION, relations: ['category.reports'] });
			await service.findAllReports({ organizationId: ORGANIZATION });

			expect(loaded).toEqual([{ category: true }, { category: { reports: true } }, undefined]);
		});

		it('answers whether the menu shows a report and no switch of any organization under MikroORM', async () => {
			const { service, findAndCount } = mikroOrmReports();

			const { items } = await service.findAllReports({
				organizationId: ORGANIZATION,
				relations: ['category.reports', 'category.reports.reportOrganizations.organization']
			});

			expect(findAndCount.mock.calls[0][1].populate).toEqual([
				'category',
				'category.reports',
				'reportOrganizations'
			]);
			expect(items[0].showInMenu).toBe(true);
			expect(JSON.stringify(items)).not.toContain('switch-');
		});
	});

	describe('categories', () => {
		it.each(WAYS_OUT_OF_A_CATEGORY)('loads nothing through `%s`', async (path) => {
			const { service, read } = categories();

			await service.findAll({ relations: ['reports', path] } as never);
			await service.findAll({ relations: asObject(path) } as never);

			expect(JSON.stringify(read.mock.calls)).not.toMatch(/reportOrganizations|ByUser/);
			expect(read.mock.calls[0][0]).toMatchObject({ relations: { reports: true } });
		});

		it.each(WAYS_OUT_OF_A_CATEGORY)('is not filtered, sorted or selected through `%s`', async (path) => {
			const { service, read } = categories();
			const criterion = asObject(path);

			await expect(service.findAll({ where: criterion } as never)).rejects.toThrow(ForbiddenException);
			await expect(service.findAll({ where: [{ name: 'Sales' }, criterion] } as never)).rejects.toThrow(
				ForbiddenException
			);
			await expect(service.findAll({ order: criterion } as never)).rejects.toThrow(ForbiddenException);
			await expect(service.findAll({ select: criterion } as never)).rejects.toThrow(ForbiddenException);
			await expect(service.findAll({ select: ['name', path] } as never)).rejects.toThrow(ForbiddenException);
			expect(read).not.toHaveBeenCalled();
		});

		it('is still filtered and sorted by its own columns and by those of its reports', async () => {
			const { service, read } = categories();
			const where = { name: 'Sales', reports: { slug: 'pipeline' } };
			const order = { name: 'ASC' };

			await service.findAll({ where, order } as never);

			expect(read.mock.calls[0][0]).toEqual({ where, order });
		});
	});
});
