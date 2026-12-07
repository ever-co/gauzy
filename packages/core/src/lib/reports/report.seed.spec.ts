// The seed copies each report's picture into the public folder after emptying it; neither is under test here.
jest.mock('../core/seeds/utils', () => ({
	...jest.requireActual('../core/seeds/utils'),
	copyAssets: (filename: string) => filename,
	removeGeneratedFiles: async () => undefined
}));

import '../core/entities/internal';

import * as os from 'os';
import { DataSource } from 'typeorm';
import { ITenant } from '@gauzy/contracts';
import { coreEntities } from '../core/entities';
import { SeedDataService } from '../core/seeds/seed-data.service';
import { DEFAULT_ORGANIZATIONS } from '../organization/default-organizations';
import { createDefaultOrganizations } from '../organization/organization.seed';
import { DEFAULT_TENANT } from '../tenant/default-tenants';
import { createDefaultTenant } from '../tenant/tenant.seed';
import { createDefaultReport } from './report.seed';

/**
 * The report catalogue the seed rebuilds, on a real SQLite database with every core table: the tenant and its
 * organizations are seeded first, as the seed does, then the catalogue. The rebuild clears every catalogue row, the
 * ones a plugin's migration filed included, so a plugin files its rows again right after it, and the organizations then
 * get their switches for the platform's own reports, as an organization the plugin's migration found has none for the
 * plugin's.
 */

const TIMEOUT = 15 * 60 * 1000;

const CONFIG = {
	dbConnectionOptions: { type: 'better-sqlite3' },
	assetOptions: { assetPublicPath: os.tmpdir() }
} as never;

/** The catalogue as the seed has always rebuilt it. */
const TODAYS_CATEGORIES = ['Invoicing', 'Payments', 'Time Off', 'Time Tracking'];
const TODAYS_REPORTS = [
	'Invoicing/client-budgets',
	'Invoicing/project-budgets',
	'Payments/amounts-owed',
	'Payments/payments',
	'Time Off/daily-limits',
	'Time Off/weekly-limits',
	'Time Tracking/apps-urls',
	'Time Tracking/expense',
	'Time Tracking/manual-time-edits',
	'Time Tracking/time-activity',
	'Time Tracking/weekly'
];

/** The rows a plugin's migration files into the catalogue, under a feature code of its own. */
const FIELD_SERVICE = {
	id: '5e1d0c3a-0000-4000-8000-0000000000c1',
	name: 'Field service',
	iconClass: 'fa-wrench',
	featureKey: 'FEATURE_ACME_FIELD_SERVICE'
};
const VISITS = {
	id: '5e1d0c3a-0000-4000-8000-0000000000d1',
	name: 'Visits',
	slug: 'acme-visits',
	categoryId: FIELD_SERVICE.id
};

async function fileFieldServiceRows(dataSource: DataSource): Promise<void> {
	await dataSource.query(
		`INSERT INTO "report_category" ("id", "name", "iconClass", "featureKey") SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM "report_category" WHERE "id" = ?)`,
		[FIELD_SERVICE.id, FIELD_SERVICE.name, FIELD_SERVICE.iconClass, FIELD_SERVICE.featureKey, FIELD_SERVICE.id]
	);
	await dataSource.query(
		`INSERT INTO "report" ("id", "name", "slug", "categoryId") SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM "report" WHERE "id" = ?)`,
		[VISITS.id, VISITS.name, VISITS.slug, VISITS.categoryId, VISITS.id]
	);
}

/** A plugin that files catalogue rows, as the seed's plugin list holds it. */
class FieldServicePlugin {
	readonly onPluginReportCatalogueSeed = jest.fn((dataSource: DataSource) => fileFieldServiceRows(dataSource));
}

/** A plugin that files none. */
class TimesheetExportPlugin {
	readonly onPluginBasicSeed = jest.fn();
}

/** A plugin whose catalogue rows cannot be filed. */
class FailingCataloguePlugin {
	readonly onPluginReportCatalogueSeed = jest.fn(async () => {
		throw new Error('report_category is locked');
	});
}

/** A plugin whose basic seed fails. */
class FailingBasicSeedPlugin {
	readonly onPluginBasicSeed = jest.fn(async () => {
		throw new Error('changelog is locked');
	});
}

describe('the report catalogue the seed rebuilds', () => {
	let dataSource: DataSource;
	let tenant: ITenant;
	let organizationCount: number;

	const categories = async (): Promise<Array<{ name: string; featureKey: string | null }>> =>
		dataSource.query(`SELECT "name", "featureKey" FROM "report_category" ORDER BY "name"`);
	const reports = async (): Promise<string[]> => {
		const rows: Array<{ category: string; slug: string }> = await dataSource.query(
			`SELECT "c"."name" AS "category", "r"."slug" AS "slug" FROM "report" "r" JOIN "report_category" "c" ON "c"."id" = "r"."categoryId" ORDER BY "c"."name", "r"."slug"`
		);
		return rows.map((row) => `${row.category}/${row.slug}`);
	};
	const switchedReports = async (): Promise<string[]> => {
		const rows: Array<{ slug: string }> = await dataSource.query(
			`SELECT "r"."slug" AS "slug" FROM "report_organization" "s" JOIN "report" "r" ON "r"."id" = "s"."reportId" WHERE "s"."tenantId" = ? ORDER BY "r"."slug"`,
			[tenant.id]
		);
		return rows.map((row) => row.slug);
	};
	const todaysSwitches = () =>
		TODAYS_REPORTS.map((report) => report.split('/')[1])
			.flatMap((slug) => Array.from({ length: organizationCount }, () => slug))
			.sort();

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		tenant = await createDefaultTenant(dataSource, DEFAULT_TENANT);
		const organizations = await createDefaultOrganizations(dataSource, tenant, DEFAULT_ORGANIZATIONS);
		organizationCount = organizations.length;
		jest.restoreAllMocks();
	}, TIMEOUT);

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		await dataSource.query(`DELETE FROM "report_organization"`);
		await dataSource.query(`DELETE FROM "report"`);
		await dataSource.query(`DELETE FROM "report_category"`);
		await fileFieldServiceRows(dataSource);
	});

	afterEach(() => jest.restoreAllMocks());

	describe('createDefaultReport', () => {
		it('rebuilds today’s catalogue and its switches when no plugin files rows, and removes the rows a migration filed', async () => {
			await createDefaultReport(dataSource, CONFIG, tenant);

			expect((await categories()).map((category) => category.name)).toEqual(TODAYS_CATEGORIES);
			expect(await reports()).toEqual(TODAYS_REPORTS);
			expect(await switchedReports()).toEqual(todaysSwitches());
		});

		it('writes the same catalogue and switches with a plugin step that files nothing', async () => {
			const fileNothing = jest.fn(async () => undefined);

			await createDefaultReport(dataSource, CONFIG, tenant, fileNothing);

			expect(fileNothing).toHaveBeenCalledTimes(1);
			expect(await categories()).toEqual(TODAYS_CATEGORIES.map((name) => ({ name, featureKey: null })));
			expect(await reports()).toEqual(TODAYS_REPORTS);
			expect(await switchedReports()).toEqual(todaysSwitches());
		});

		it('lets the plugins file their rows once the platform’s list is saved and before the switches are given', async () => {
			let seen: { reports: string[]; switches: string[] } | undefined;
			const refile = jest.fn(async () => {
				seen = { reports: await reports(), switches: await switchedReports() };
				await fileFieldServiceRows(dataSource);
			});

			await createDefaultReport(dataSource, CONFIG, tenant, refile);

			expect(seen).toEqual({ reports: TODAYS_REPORTS, switches: [] });
			expect(await categories()).toEqual(
				expect.arrayContaining([{ name: 'Field service', featureKey: 'FEATURE_ACME_FIELD_SERVICE' }])
			);
			expect(await reports()).toEqual(['Field service/acme-visits', ...TODAYS_REPORTS]);
			expect(await switchedReports()).toEqual(todaysSwitches());
		});
	});

	describe('SeedDataService', () => {
		/** The seed over this database, with `plugins` loaded. */
		function seedWith(plugins: object[]): SeedDataService {
			const instances = new Map<unknown, object>(plugins.map((plugin) => [plugin.constructor, plugin]));
			const moduleRef = { get: (type: unknown) => instances.get(type) };
			const configService = { plugins: plugins.map((plugin) => plugin.constructor), getConfig: () => CONFIG };
			const seed = new SeedDataService(moduleRef as never, configService as never);
			seed.dataSource = dataSource;
			seed.tenant = tenant;
			return seed;
		}

		it('hands each loaded plugin that files catalogue rows the seed’s data source, and keeps the rows it files', async () => {
			const fieldService = new FieldServicePlugin();
			const timesheetExport = new TimesheetExportPlugin();

			await seedWith([timesheetExport, fieldService])['seedReportsData']();

			expect(fieldService.onPluginReportCatalogueSeed).toHaveBeenCalledTimes(1);
			expect(fieldService.onPluginReportCatalogueSeed).toHaveBeenCalledWith(dataSource);
			expect(timesheetExport.onPluginBasicSeed).not.toHaveBeenCalled();
			expect(await reports()).toContain('Field service/acme-visits');
			expect(await switchedReports()).toEqual(todaysSwitches());
		});

		it('seeds today’s catalogue and switches when no loaded plugin files catalogue rows', async () => {
			await seedWith([new TimesheetExportPlugin()])['seedReportsData']();

			expect(await reports()).toEqual(TODAYS_REPORTS);
			expect(await switchedReports()).toEqual(todaysSwitches());
		});

		it('still gives the switches when a plugin cannot file its rows', async () => {
			const failing = new FailingCataloguePlugin();

			await seedWith([failing])['seedReportsData']();

			expect(failing.onPluginReportCatalogueSeed).toHaveBeenCalledTimes(1);
			expect(await reports()).toEqual(TODAYS_REPORTS);
			expect(await switchedReports()).toEqual(todaysSwitches());
		});

		it('still lets the plugins after a failing one file their rows, and gives the switches', async () => {
			const failing = new FailingCataloguePlugin();
			const fieldService = new FieldServicePlugin();
			const log = jest.spyOn(console, 'log');

			await seedWith([failing, fieldService])['seedReportsData']();

			expect(failing.onPluginReportCatalogueSeed).toHaveBeenCalledTimes(1);
			expect(fieldService.onPluginReportCatalogueSeed).toHaveBeenCalledWith(dataSource);
			expect(await reports()).toEqual(['Field service/acme-visits', ...TODAYS_REPORTS]);
			expect(await switchedReports()).toEqual(todaysSwitches());
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining('[FailingCataloguePlugin]: report_category is locked')
			);
		});

		it('keeps stopping the other seed methods at the first plugin that fails', async () => {
			const failing = new FailingBasicSeedPlugin();
			const timesheetExport = new TimesheetExportPlugin();

			await expect(
				seedWith([failing, timesheetExport])['bootstrapPluginSeedMethods']('onPluginBasicSeed')
			).rejects.toThrow('changelog is locked');

			expect(timesheetExport.onPluginBasicSeed).not.toHaveBeenCalled();
		});
	});
});
