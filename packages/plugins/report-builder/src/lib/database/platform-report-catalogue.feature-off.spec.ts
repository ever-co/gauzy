/**
 * What the Reports page, the Reports menu, the category list and a new organization's report switches list, read
 * through the core report services and their catalogue feature filter on a real SQLite database, before and after the
 * "Platform" category is filed: with the report builder off for the tenant they list exactly what they listed before;
 * with it on, the category and its reports join them.
 *
 * The three catalogue tables are mapped by schemas that state the columns and relations the platform's entities give
 * them: this package compiles the kernel's files with its own settings (strict types, standard class fields), under
 * which TypeORM cannot map the whole entity graph. `@gauzy/core` is the shared migration helpers here, for the seed:
 * its barrel boots the whole application graph.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import '@gauzy/core/src/lib/core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, EntitySchema, EntitySchemaColumnOptions, In } from 'typeorm';
import { IReport, IReportCategory, IReportOrganization } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core/src/lib/core/context';
import { ReportCategoryService } from '@gauzy/core/src/lib/reports/report-category.service';
import { ReportFeatureFilter } from '@gauzy/core/src/lib/reports/report-feature-filter';
import { ReportOrganizationService } from '@gauzy/core/src/lib/reports/report-organization.service';
import { ReportService } from '@gauzy/core/src/lib/reports/report.service';
import { TypeOrmReportCategoryRepository } from '@gauzy/core/src/lib/reports/repository/type-orm-report-category.repository';
import { TypeOrmReportOrganizationRepository } from '@gauzy/core/src/lib/reports/repository/type-orm-report-organization.repository';
import { TypeOrmReportRepository } from '@gauzy/core/src/lib/reports/repository/type-orm-report.repository';
import { PLATFORM_CATALOGUE_REPORTS, PLATFORM_REPORT_CATEGORY } from '../report-builder.catalogue';
import { SeedPlatformReportCatalogue1791000037990 } from './migrations/1791000037990-SeedPlatformReportCatalogue';

const ACME = '7c1e4f20-0000-4000-8000-000000000001';
const ACME_WEST = '7c1e4f20-0000-4000-8000-0000000000a1';

/** The report builder's feature code. */
const REPORT_BUILDER = PLATFORM_REPORT_CATEGORY.featureKey;

/** The columns of the platform's base entity the catalogue services read. */
const BASE_COLUMNS: Record<string, EntitySchemaColumnOptions> = {
	id: { type: String, primary: true, generated: 'uuid' },
	createdAt: { type: Date, createDate: true },
	updatedAt: { type: Date, updateDate: true },
	deletedAt: { type: Date, deleteDate: true, nullable: true },
	isActive: { type: Boolean, default: true, nullable: true },
	isArchived: { type: Boolean, default: false, nullable: true }
};

const CategoryTable = new EntitySchema<IReportCategory>({
	name: 'CatalogueCategory',
	tableName: 'report_category',
	columns: {
		...BASE_COLUMNS,
		name: { type: String },
		iconClass: { type: String, nullable: true },
		featureKey: { type: String, length: 64, nullable: true }
	},
	relations: { reports: { type: 'one-to-many', target: 'CatalogueReport', inverseSide: 'category' } }
});

const ReportTable = new EntitySchema<IReport>({
	name: 'CatalogueReport',
	tableName: 'report',
	columns: {
		...BASE_COLUMNS,
		name: { type: String },
		slug: { type: String, nullable: true },
		description: { type: String, nullable: true },
		image: { type: String, nullable: true },
		iconClass: { type: String, nullable: true },
		showInMenu: { type: Boolean, default: false },
		featureKey: { type: String, length: 64, nullable: true },
		categoryId: { type: String }
	},
	relations: {
		category: {
			type: 'many-to-one',
			target: 'CatalogueCategory',
			joinColumn: { name: 'categoryId' },
			inverseSide: 'reports',
			onDelete: 'CASCADE'
		},
		reportOrganizations: { type: 'one-to-many', target: 'CatalogueSwitch', inverseSide: 'report' }
	}
});

const SwitchTable = new EntitySchema<IReportOrganization>({
	name: 'CatalogueSwitch',
	tableName: 'report_organization',
	columns: {
		...BASE_COLUMNS,
		tenantId: { type: String, nullable: true },
		organizationId: { type: String, nullable: true },
		isEnabled: { type: Boolean, default: true }
	},
	relations: {
		report: {
			type: 'many-to-one',
			target: 'CatalogueReport',
			joinColumn: { name: 'reportId' },
			inverseSide: 'reportOrganizations',
			onDelete: 'CASCADE'
		}
	}
});

/** The catalogue the platform's seed files today: each category with the slugs of its reports. */
const TODAYS_CATALOGUE: ReadonlyArray<{ name: string; iconClass: string; slugs: string[] }> = [
	{
		name: 'Time Tracking',
		iconClass: 'fa-clock',
		slugs: ['time-activity', 'weekly', 'apps-urls', 'manual-time-edits', 'expense']
	},
	{ name: 'Payments', iconClass: 'fa-credit-card', slugs: ['amounts-owed', 'payments'] },
	{ name: 'Time Off', iconClass: 'fa-stopwatch', slugs: ['weekly-limits', 'daily-limits'] },
	{ name: 'Invoicing', iconClass: 'fa-file-invoice-dollar', slugs: ['project-budgets', 'client-budgets'] }
];

/** The slugs Acme West switched on in its menu. */
const MENU_SLUGS = ['time-activity', 'weekly'];

const TODAYS_SLUGS = TODAYS_CATALOGUE.flatMap((category) => category.slugs).sort();
const PLATFORM_SLUGS = PLATFORM_CATALOGUE_REPORTS.map((report) => report.slug);

let newOrganizationCount = 0;

/** An organization of Acme created now, with an id of its own. */
function newOrganization() {
	newOrganizationCount += 1;
	const suffix = String(newOrganizationCount).padStart(12, '0');
	return { id: `7c1e4f20-0000-4000-8000-${suffix}`, tenantId: ACME };
}

/** The report services as the platform builds them, over the database, for a tenant with only `enabled` on. */
function servicesOver(dataSource: DataSource, enabled: readonly string[]) {
	const featureService = {
		isFeatureEnabled: async (code: string) => enabled.includes(code),
		isFeatureEnabledIn: async (code: string) => enabled.includes(code)
	};
	const reports = new TypeOrmReportRepository(dataSource.getRepository(ReportTable) as never);
	const categories = new TypeOrmReportCategoryRepository(dataSource.getRepository(CategoryTable) as never);
	const switches = new TypeOrmReportOrganizationRepository(dataSource.getRepository(SwitchTable) as never);
	const filter = new ReportFeatureFilter(featureService as never, categories, {} as never);
	const categoryService = new ReportCategoryService(categories, {} as never, filter);
	return {
		reportService: new ReportService(reports, {} as never, categoryService, filter),
		categoryService,
		switchService: new ReportOrganizationService(reports, {} as never, switches, {} as never, filter),
		filter,
		switches
	};
}

/** What a reader of Acme West sees: the Reports page, the menu and the category list, as plain rows. */
async function listedFor(dataSource: DataSource, enabled: readonly string[]) {
	const { reportService, categoryService } = servicesOver(dataSource, enabled);
	const page = await reportService.findAllReports({
		organizationId: ACME_WEST,
		tenantId: ACME,
		relations: ['category']
	});
	const menu = await reportService.getMenuItems({ organizationId: ACME_WEST, tenantId: ACME } as never);
	const categoryList = await categoryService.findAll();
	const categoriesWithReports = await categoryService.findAll({ relations: { reports: true } } as never);
	return JSON.parse(JSON.stringify({ page, menu, categoryList, categoriesWithReports }));
}

/**
 * The slugs of the reports a new organization of Acme gets a switch for: the reports the service hands the filter's
 * verdict for that organization, one switch each. The switch rows themselves are not written: this package compiles
 * the kernel's entity classes with class fields that reset what their constructor assigns.
 */
async function newOrganizationSwitches(dataSource: DataSource, enabled: readonly string[]): Promise<string[]> {
	const { switchService, filter, switches } = servicesOver(dataSource, enabled);
	const organization = newOrganization();
	const verdict = jest.spyOn(filter, 'listedReports');
	const save = jest.spyOn(switches, 'save').mockImplementation(async (rows) => rows as never);

	await switchService.bulkCreateOrganizationReport(organization as never);

	expect(verdict).toHaveBeenCalledWith(expect.any(Array), { tenantId: ACME, organizationId: organization.id });
	const listed: IReport[] = await verdict.mock.results[0].value;
	expect(save.mock.calls[0][0]).toHaveLength(listed.length);
	return listed.map((report) => String(report.slug)).sort();
}

/** Files today's catalogue, and Acme West's menu switches. */
async function fileTodaysCatalogue(dataSource: DataSource): Promise<void> {
	for (const { name, iconClass, slugs } of TODAYS_CATALOGUE) {
		const category = await dataSource.getRepository(CategoryTable).save({ name, iconClass });
		for (const slug of slugs) {
			await dataSource.getRepository(ReportTable).save({ name: slug, slug, categoryId: category.id });
		}
	}
	const menu = await dataSource.getRepository(ReportTable).findBy({ slug: In(MENU_SLUGS) });
	for (const report of menu) {
		await dataSource
			.getRepository(SwitchTable)
			.save({ report: { id: report.id }, tenantId: ACME, organizationId: ACME_WEST, isEnabled: true });
	}
}

async function seedPlatformCatalogue(dataSource: DataSource): Promise<void> {
	const queryRunner = dataSource.createQueryRunner();
	try {
		await new SeedPlatformReportCatalogue1791000037990().up(queryRunner);
	} finally {
		await queryRunner.release();
	}
}

describe('the report catalogue with the Platform category filed', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-platform-catalogue-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			entities: [CategoryTable, ReportTable, SwitchTable],
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		await fileTodaysCatalogue(dataSource);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(ACME);
		jest.spyOn(console, 'time').mockImplementation(() => undefined);
		jest.spyOn(console, 'timeEnd').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it('lists what it listed before on the Reports page, in the menu and among the categories while the feature is off', async () => {
		const before = await listedFor(dataSource, []);

		await seedPlatformCatalogue(dataSource);

		expect(await listedFor(dataSource, [])).toEqual(before);
		expect(before.page.total).toBe(11);
		expect(before.page.items.map((report: IReport) => report.slug).sort()).toEqual(TODAYS_SLUGS);
		expect(before.menu.map((report: IReport) => report.slug).sort()).toEqual([...MENU_SLUGS].sort());
		expect(before.categoryList.items.map((category: IReportCategory) => category.name).sort()).toEqual(
			TODAYS_CATALOGUE.map((category) => category.name).sort()
		);
	});

	it('gives a new organization the switches it got before while the feature is off', async () => {
		const before = await newOrganizationSwitches(dataSource, []);

		await seedPlatformCatalogue(dataSource);

		expect(await newOrganizationSwitches(dataSource, [])).toEqual(before);
		expect(before).toEqual(TODAYS_SLUGS);
	});

	it('lists the Platform category and its reports once the feature is on, and gives a new organization their switches', async () => {
		await seedPlatformCatalogue(dataSource);

		const listed = await listedFor(dataSource, [REPORT_BUILDER]);

		const pageSlugs = listed.page.items.map((report: IReport) => report.slug).sort();
		expect(pageSlugs).toEqual([...TODAYS_SLUGS, ...PLATFORM_SLUGS].sort());
		expect(listed.page.total).toBe(22);
		const platform = listed.categoriesWithReports.items.find(
			(category: IReportCategory) => category.id === PLATFORM_REPORT_CATEGORY.id
		);
		expect(platform?.name).toBe('Platform');
		expect(platform?.reports.map((report: IReport) => report.slug).sort()).toEqual([...PLATFORM_SLUGS].sort());
		expect(listed.menu.map((report: IReport) => report.slug).sort()).toEqual([...MENU_SLUGS].sort());
		expect(await newOrganizationSwitches(dataSource, [REPORT_BUILDER])).toEqual(
			[...TODAYS_SLUGS, ...PLATFORM_SLUGS].sort()
		);
	});
});
