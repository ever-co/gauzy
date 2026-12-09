import '../core/entities/internal';

import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud';
import { MultiORMEnum } from '../core/utils';
import { ReportFeatureFilter } from './report-feature-filter';
import { ReportCategoryService } from './report-category.service';
import { ReportOrganizationService } from './report-organization.service';
import { ReportService } from './report.service';

const TENANT = 'tenant-acme';
const ORGANIZATION = 'org-acme-west';

const TIME_TRACKING = { id: 'time-tracking', name: 'Time Tracking', featureKey: null };
const SALES = { id: 'sales', name: 'Sales', featureKey: 'FEATURE_SALES_REPORTS' };

const TIME_ACTIVITY = { id: 'time-activity', name: 'Time & Activity', categoryId: 'time-tracking', featureKey: null };
const WEEKLY_LIMITS = { id: 'weekly-limits', name: 'Weekly limits', categoryId: 'time-tracking', featureKey: null };
const PIPELINE = { id: 'pipeline', name: 'Pipeline', categoryId: 'sales', featureKey: null };
const FORECAST = {
	id: 'forecast',
	name: 'Forecast',
	categoryId: 'time-tracking',
	featureKey: 'FEATURE_CRM_FORECASTING'
};

const CATALOGUE = [TIME_ACTIVITY, WEEKLY_LIMITS, PIPELINE, FORECAST];

/** The filter over a fixed category table and a tenant with only the features in `enabled` on. */
function filterWith(enabled: string[], categories = [TIME_TRACKING, SALES]) {
	const featureService = {
		isFeatureEnabled: jest.fn(async (code: string) => enabled.includes(code)),
		isFeatureEnabledIn: jest.fn(async (code: string) => enabled.includes(code))
	};
	const typeOrmCategories = { find: jest.fn(async () => categories) };
	const filter = new ReportFeatureFilter(featureService as never, typeOrmCategories as never, {} as never);
	return { filter, featureService, typeOrmCategories };
}

/** A query builder that answers the reports it is given, as the report service's TypeORM arm reads them. */
function queryBuilderOf(items: object[]) {
	const qb: Record<string, jest.Mock> = {};
	for (const step of ['setFindOptions', 'leftJoinAndSelect', 'innerJoin', 'andWhere']) {
		qb[step] = jest.fn(() => qb);
	}
	qb.getManyAndCount = jest.fn(async () => [
		items.map((item) => ({ ...item, reportOrganizations: [] })),
		items.length
	]);
	qb.getMany = jest.fn(async () => items.map((item) => ({ ...item })));
	return qb;
}

function reportServiceWith(enabled: string[], items: object[] = CATALOGUE) {
	const { filter, featureService } = filterWith(enabled);
	const repository = { createQueryBuilder: jest.fn(() => queryBuilderOf(items)) };
	const service = new ReportService(repository as never, {} as never, {} as never, filter);
	return { service, featureService };
}

const idsOf = (rows: Array<{ id?: string }>) => rows.map((row) => row.id);

type Row = Record<string, unknown>;

/**
 * The rows as a TypeORM read answers them: under a select that names columns, those columns alone, not even `id`; the
 * reports a category was read with are narrowed the same way when the select names columns of theirs.
 */
function asRead(rows: Row[], select?: Row): Row[] {
	const named = Object.entries(select ?? {}).filter(([, wanted]) => Boolean(wanted));
	if (named.length === 0) {
		return rows.map((row) => ({ ...row }));
	}
	return rows.map((row) =>
		Object.fromEntries(
			named.map(([column, wanted]) => {
				const value = row[column];
				const nested = typeof wanted === 'object' && Array.isArray(value);
				return [column, nested ? asRead(value as Row[], wanted as Row) : value];
			})
		)
	);
}

/** A category service whose base read answers `table` as TypeORM reads it, with every keyed feature off. */
function categoryServiceOver(table: Row[], categories = [TIME_TRACKING, SALES]) {
	const { filter, featureService } = filterWith([], categories);
	const service = new ReportCategoryService({} as never, {} as never, filter);
	const read = jest.spyOn(CrudService.prototype, 'findAll').mockImplementation(async (options) => {
		const items = asRead(table, (options as { select?: Row } | undefined)?.select);
		return { items, total: items.length } as never;
	});
	return { service, read, featureService };
}

describe('the report catalogue feature filter', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
	});

	afterEach(() => jest.restoreAllMocks());

	describe('with every keyed feature off', () => {
		it('lists only the platform’s own reports on the Reports page, with the total they make', async () => {
			const { service } = reportServiceWith([]);

			const page = await service.findAllReports({ organizationId: ORGANIZATION });

			expect(idsOf(page.items)).toEqual(['time-activity', 'weekly-limits']);
			expect(page.total).toBe(2);
		});

		it('lists only the platform’s own reports in the menu', async () => {
			const { service } = reportServiceWith([]);

			const menu = await service.getMenuItems({ organizationId: ORGANIZATION } as never);

			expect(idsOf(menu)).toEqual(['time-activity', 'weekly-limits']);
		});

		it('gives a new organization a switch for the platform’s own reports only, judged for that organization', async () => {
			const { filter, featureService } = filterWith([]);
			const reports = { find: jest.fn(async () => CATALOGUE) };
			const switches = { save: jest.fn(async (rows: unknown[]) => rows) };
			const service = new ReportOrganizationService(
				reports as never,
				{} as never,
				switches as never,
				{} as never,
				filter
			);

			const created = await service.bulkCreateOrganizationReport({ id: ORGANIZATION, tenantId: TENANT } as never);

			expect(created.map((row) => row.report?.id)).toEqual(['time-activity', 'weekly-limits']);
			expect(featureService.isFeatureEnabledIn).toHaveBeenCalledWith('FEATURE_CRM_FORECASTING', {
				tenantId: TENANT,
				organizationId: ORGANIZATION
			});
			expect(featureService.isFeatureEnabled).not.toHaveBeenCalled();
		});

		it('leaves out a category whose feature is off', async () => {
			const { filter } = filterWith([]);
			const service = new ReportCategoryService({} as never, {} as never, filter);
			jest.spyOn(CrudService.prototype, 'findAll').mockResolvedValue({
				items: [TIME_TRACKING, SALES],
				total: 2
			} as never);

			const page = await service.findAll();

			expect(page).toEqual({ items: [TIME_TRACKING], total: 1 });
		});

		it('cuts the category page after the filter, so a hidden category never leaves it short', async () => {
			const OPERATIONS = { id: 'operations', name: 'Operations', featureKey: null };
			const { filter } = filterWith([], [SALES, TIME_TRACKING, OPERATIONS]);
			const service = new ReportCategoryService({} as never, {} as never, filter);
			const read = jest
				.spyOn(CrudService.prototype, 'findAll')
				.mockResolvedValue({ items: [SALES, TIME_TRACKING, OPERATIONS], total: 3 } as never);

			const first = await service.findAll({ skip: 0, take: 1 } as never);
			const second = await service.findAll({ skip: 1, take: 1 } as never);

			expect(first).toEqual({ items: [TIME_TRACKING], total: 2 });
			expect(second).toEqual({ items: [OPERATIONS], total: 2 });
			expect(read.mock.calls[0][0]).not.toHaveProperty('take');
		});

		it('hides a category read without its key column', async () => {
			const { filter } = filterWith([]);
			const service = new ReportCategoryService({} as never, {} as never, filter);
			const selected = [
				{ id: 'time-tracking', name: 'Time Tracking' },
				{ id: 'sales', name: 'Sales' }
			];
			jest.spyOn(CrudService.prototype, 'findAll').mockResolvedValue({ items: selected, total: 2 } as never);

			const page = await service.findAll({ select: { id: true, name: true } } as never);

			expect(page.items.map((category) => category.id)).toEqual(['time-tracking']);
		});

		it('hides a category under a select that names only its name, and answers only the columns named', async () => {
			const { service, read } = categoryServiceOver([TIME_TRACKING, SALES]);

			const named = await service.findAll({ select: { name: true } } as never);
			const withId = await service.findAll({ select: { id: true, name: true } } as never);

			// A narrowed TypeORM read answers no `id`: the read takes the filter's columns too, and the rows drop them.
			expect(read.mock.calls[0][0]).toMatchObject({ select: { name: true, id: true, featureKey: true } });
			expect(named).toStrictEqual({ items: [{ name: 'Time Tracking' }], total: 1 });
			expect(withId).toStrictEqual({ items: [{ id: 'time-tracking', name: 'Time Tracking' }], total: 1 });
		});

		it('hides a report a category was read with under a select that names only its name', async () => {
			const { service, read } = categoryServiceOver([
				{ ...TIME_TRACKING, reports: [TIME_ACTIVITY, FORECAST] },
				{ ...SALES, reports: [PIPELINE] }
			]);

			const page = await service.findAll({
				select: { name: true, reports: { name: true } },
				relations: { reports: true }
			} as never);

			expect(read.mock.calls[0][0]).toMatchObject({ select: { reports: { name: true, featureKey: true } } });
			expect(page).toStrictEqual({
				items: [{ name: 'Time Tracking', reports: [{ name: 'Time & Activity' }] }],
				total: 1
			});
		});

		it('keeps the `id` MikroORM reads whatever a select names', async () => {
			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
			const { filter } = filterWith([]);
			const service = new ReportCategoryService({} as never, {} as never, filter);
			const table: Row[] = [TIME_TRACKING, SALES];
			jest.spyOn(CrudService.prototype, 'findAll').mockImplementation(async (options) => {
				const narrowed = asRead(table, (options as { select?: Row }).select);
				const items = narrowed.map((row, index) => ({ ...row, id: table[index].id }));
				return { items, total: items.length } as never;
			});

			const page = await service.findAll({ select: { name: true } } as never);

			expect(page).toStrictEqual({ items: [{ id: 'time-tracking', name: 'Time Tracking' }], total: 1 });
		});

		it('leaves out the reports a category was read with when their own feature is off', async () => {
			const { filter } = filterWith([]);
			const withReports = [{ ...TIME_TRACKING, reports: [TIME_ACTIVITY, FORECAST] }];

			const [category] = await filter.listedCategories(withReports);

			expect(category.reports.map((report) => report.id)).toEqual(['time-activity']);
		});
	});

	describe('with a feature on', () => {
		it('lists the rows of that feature, and a row keyed apart from its category follows its own key', async () => {
			const { service } = reportServiceWith(['FEATURE_CRM_FORECASTING']);

			const page = await service.findAllReports({ organizationId: ORGANIZATION });

			// Pipeline sits in the sales category, whose feature is off; Forecast is keyed on its own and listed.
			expect(idsOf(page.items)).toEqual(['time-activity', 'weekly-limits', 'forecast']);
		});

		it('lists a category’s reports once its feature is on', async () => {
			const { service } = reportServiceWith(['FEATURE_SALES_REPORTS']);

			const page = await service.findAllReports({ organizationId: ORGANIZATION });

			expect(idsOf(page.items)).toEqual(['time-activity', 'weekly-limits', 'pipeline']);
		});
	});

	describe('a catalogue without keys', () => {
		it('lists every row as before and looks up no feature', async () => {
			const { filter, featureService } = filterWith([], [TIME_TRACKING]);
			const unkeyed = [TIME_ACTIVITY, WEEKLY_LIMITS];

			expect(await filter.listedReports(unkeyed)).toEqual(unkeyed);
			expect(await filter.listedCategories([TIME_TRACKING])).toEqual([TIME_TRACKING]);
			expect(featureService.isFeatureEnabled).not.toHaveBeenCalled();
		});

		it('answers a narrowed category read as before and looks up no feature', async () => {
			const { service, featureService } = categoryServiceOver([TIME_TRACKING], [TIME_TRACKING]);

			const page = await service.findAll({ select: { name: true } } as never);

			expect(page).toStrictEqual({ items: [{ name: 'Time Tracking' }], total: 1 });
			expect(featureService.isFeatureEnabled).not.toHaveBeenCalled();
		});

		it('pages the categories by a skip and take read from a query string, as the base read does', async () => {
			const OPERATIONS = { id: 'operations', name: 'Operations', featureKey: null };
			const INVOICING = { id: 'invoicing', name: 'Invoicing', featureKey: null };
			const { filter } = filterWith([], [TIME_TRACKING, OPERATIONS, INVOICING]);
			const service = new ReportCategoryService({} as never, {} as never, filter);
			jest.spyOn(CrudService.prototype, 'findAll').mockResolvedValue({
				items: [TIME_TRACKING, OPERATIONS, INVOICING],
				total: 3
			} as never);

			// The list route binds its query string without transforming it, so `?skip=1&take=1` arrives as two strings.
			const page = await service.findAll({ skip: '1', take: '1' } as never);

			expect(page).toEqual({ items: [OPERATIONS], total: 3 });
		});

		it('asks about each feature once, however many rows carry it', async () => {
			const { filter, featureService } = filterWith(['FEATURE_SALES_REPORTS']);
			const sameCategory = [PIPELINE, { ...PIPELINE, id: 'pipeline-by-owner' }, { ...PIPELINE, id: 'won-deals' }];

			await filter.listedReports(sameCategory);

			expect(featureService.isFeatureEnabled).toHaveBeenCalledTimes(1);
		});
	});
});
