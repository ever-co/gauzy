jest.mock('@gauzy/config', () => ({ getConfig: jest.fn() }));

import { DynamicModule, Logger, Type } from '@nestjs/common';
import { getConfig } from '@gauzy/config';
import {
	GauzyCorePlugin,
	registerDashboardTemplates,
	registerReportDatasets,
	registerReportDefinitions
} from '@gauzy/plugin';
import { PluginReportRegistry } from './plugin-report.registry';

@GauzyCorePlugin({
	reports: {
		datasets: registerReportDatasets([{ key: 'sales.orders' }, { key: 'sales.invoices' }]),
		definitions: registerReportDefinitions([
			{ key: 'sales.monthly_revenue', version: 3, catalogueSlug: 'monthly-revenue' },
			{ key: 'sales.open_orders', version: 1 }
		]),
		dashboardTemplates: registerDashboardTemplates([{ key: 'sales.overview', version: 2 }])
	}
})
class AcmeSalesPlugin {}

@GauzyCorePlugin({
	reports: () => ({
		datasets: registerReportDatasets([{ key: 'stock.levels' }, { key: 'sales.orders' }]),
		definitions: registerReportDefinitions([
			{ key: 'stock.valuation', version: 1, catalogueSlug: 'monthly-revenue' },
			{ key: 'stock.reorder', version: 0 },
			{ key: 'stock.turnover', version: 1.5 },
			{ key: 'sales.open_orders', version: 4 }
		]),
		dashboardTemplates: registerDashboardTemplates([{ key: 'stock.overview', version: -1 }])
	})
})
class AcmeStockPlugin {}

@GauzyCorePlugin({
	reports: {
		definitions: registerReportDefinitions([
			{ key: 'sales.monthly_revenue', version: 0, catalogueSlug: 'monthly-revenue' }
		]),
		dashboardTemplates: registerDashboardTemplates([{ key: 'sales.overview', version: -1 }])
	}
})
class AcmeLedgerPlugin {}

@GauzyCorePlugin({ permissions: [{ value: 'ACME_NOTES_VIEW', label: 'View notes' }] })
class AcmeNotesPlugin {}

@GauzyCorePlugin({ reports: { datasets: [{ key: '' }, null] } })
class AcmeBrokenPlugin {}

function bootWith(...plugins: Array<Type<unknown> | DynamicModule>): PluginReportRegistry {
	(getConfig as jest.Mock).mockReturnValue({ plugins });
	const registry = new PluginReportRegistry();
	registry.onModuleInit();
	return registry;
}

describe('PluginReportRegistry', () => {
	let warn: jest.SpyInstance;
	let log: jest.SpyInstance;

	beforeEach(() => {
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('is empty when no loaded plugin declares reports', () => {
		const registry = bootWith(AcmeNotesPlugin);

		expect(registry.datasets()).toEqual([]);
		expect(registry.definitions()).toEqual([]);
		expect(registry.templates()).toEqual([]);
		expect(registry.report()).toEqual({ accepted: [], refused: [] });
	});

	it('is empty when the configuration lists no plugin', () => {
		(getConfig as jest.Mock).mockReturnValue({});
		const registry = new PluginReportRegistry();
		registry.onModuleInit();

		expect(registry.report()).toEqual({ accepted: [], refused: [] });
	});

	it('unions the declarations of every plugin, the function form included', () => {
		const registry = bootWith(AcmeSalesPlugin, AcmeStockPlugin);

		expect(registry.datasets().map((dataset) => dataset.key)).toEqual([
			'sales.orders',
			'sales.invoices',
			'stock.levels'
		]);
		expect(registry.dataset('stock.levels')).toEqual({ key: 'stock.levels' });
		expect(registry.templates().map((template) => template.key)).toEqual(['sales.overview']);
	});

	it('keeps the first declaration of a key and lists the duplicate with the plugin that holds it', () => {
		const registry = bootWith(AcmeSalesPlugin, AcmeStockPlugin);
		const { refused } = registry.report();

		expect(registry.definition('sales.open_orders')).toEqual({ key: 'sales.open_orders', version: 1 });
		expect(refused).toEqual(
			expect.arrayContaining([
				{
					kind: 'reports.datasets',
					key: 'sales.orders',
					plugin: 'AcmeStockPlugin',
					reason: 'DUPLICATE_KEY',
					heldBy: 'AcmeSalesPlugin'
				},
				{
					kind: 'reports.definitions',
					key: 'sales.open_orders',
					plugin: 'AcmeStockPlugin',
					reason: 'DUPLICATE_KEY',
					heldBy: 'AcmeSalesPlugin'
				}
			])
		);
	});

	it('answers the shipped version of a definition and of a template', () => {
		const registry = bootWith(AcmeSalesPlugin);

		expect(registry.definition('sales.monthly_revenue')?.version).toBe(3);
		expect(registry.template('sales.overview')?.version).toBe(2);
	});

	it('refuses a definition or a template whose version is not a positive whole number', () => {
		const registry = bootWith(AcmeSalesPlugin, AcmeStockPlugin);
		const invalid = registry
			.report()
			.refused.filter((refusal) => refusal.reason === 'INVALID_VERSION')
			.map((refusal) => refusal.key);

		expect(invalid).toEqual(['stock.reorder', 'stock.turnover', 'stock.overview']);
		expect(registry.definition('stock.reorder')).toBeUndefined();
		expect(registry.template('stock.overview')).toBeUndefined();
	});

	it('finds a definition by the catalogue report it opens from', () => {
		const registry = bootWith(AcmeSalesPlugin);

		expect(registry.definitionByCatalogueSlug('monthly-revenue')?.key).toBe('sales.monthly_revenue');
		expect(registry.definitionByCatalogueSlug('unknown-report')).toBeUndefined();
	});

	it('refuses a second definition that opens from the same catalogue report', () => {
		const registry = bootWith(AcmeSalesPlugin, AcmeStockPlugin);

		expect(registry.definition('stock.valuation')).toBeUndefined();
		expect(registry.report().refused).toContainEqual({
			kind: 'reports.definitions',
			key: 'stock.valuation',
			plugin: 'AcmeStockPlugin',
			reason: 'DUPLICATE_CATALOGUE_SLUG',
			heldBy: 'AcmeSalesPlugin'
		});
		expect(warn).toHaveBeenCalledWith(
			'Ignoring the reports.definitions declaration "stock.valuation" of AcmeStockPlugin: ' +
				'another definition already opens from the same catalogue report, in AcmeSalesPlugin; ' +
				'the first declaration wins.'
		);
	});

	it('reports a key another plugin holds as a duplicate whatever else the declaration gets wrong', () => {
		const registry = bootWith(AcmeSalesPlugin, AcmeLedgerPlugin);

		expect(registry.report().refused).toEqual([
			{
				kind: 'reports.definitions',
				key: 'sales.monthly_revenue',
				plugin: 'AcmeLedgerPlugin',
				reason: 'DUPLICATE_KEY',
				heldBy: 'AcmeSalesPlugin'
			},
			{
				kind: 'reports.dashboardTemplates',
				key: 'sales.overview',
				plugin: 'AcmeLedgerPlugin',
				reason: 'DUPLICATE_KEY',
				heldBy: 'AcmeSalesPlugin'
			}
		]);
	});

	it('refuses a declaration without a key', () => {
		const registry = bootWith(AcmeBrokenPlugin);

		expect(registry.datasets()).toEqual([]);
		expect(registry.report().refused).toEqual([
			{ kind: 'reports.datasets', key: '', plugin: 'AcmeBrokenPlugin', reason: 'MISSING_KEY' },
			{ kind: 'reports.datasets', key: '', plugin: 'AcmeBrokenPlugin', reason: 'MISSING_KEY' }
		]);
	});

	it('lists every accepted declaration with its plugin in the report', () => {
		const registry = bootWith(AcmeSalesPlugin);

		expect(registry.report().accepted).toEqual([
			{ kind: 'reports.datasets', key: 'sales.orders', plugin: 'AcmeSalesPlugin' },
			{ kind: 'reports.datasets', key: 'sales.invoices', plugin: 'AcmeSalesPlugin' },
			{ kind: 'reports.definitions', key: 'sales.monthly_revenue', plugin: 'AcmeSalesPlugin' },
			{ kind: 'reports.definitions', key: 'sales.open_orders', plugin: 'AcmeSalesPlugin' },
			{ kind: 'reports.dashboardTemplates', key: 'sales.overview', plugin: 'AcmeSalesPlugin' }
		]);
	});

	it('reports a plugin class without a name as unknown', () => {
		const anonymousPlugin: Type<unknown> = [class {}][0];
		GauzyCorePlugin({ reports: { datasets: registerReportDatasets([{ key: 'notes.pages' }]) } })(anonymousPlugin);

		const registry = bootWith(anonymousPlugin);

		expect(registry.report().accepted).toEqual([
			{ kind: 'reports.datasets', key: 'notes.pages', plugin: 'unknown' }
		]);
	});

	it('reports a dynamic module whose class has no name as unknown', () => {
		const anonymousPlugin: Type<unknown> = [class {}][0];
		GauzyCorePlugin({ reports: { datasets: registerReportDatasets([{ key: 'notes.pages' }]) } })(anonymousPlugin);

		const registry = bootWith({ module: anonymousPlugin });

		expect(registry.report().accepted).toEqual([
			{ kind: 'reports.datasets', key: 'notes.pages', plugin: 'unknown' }
		]);
	});

	it('logs every refusal at boot with the plugin that holds the key', () => {
		bootWith(AcmeSalesPlugin, AcmeStockPlugin);

		expect(warn).toHaveBeenCalledWith(
			'Ignoring the reports.datasets declaration "sales.orders" of AcmeStockPlugin: ' +
				'AcmeSalesPlugin already declares the key, and the first declaration wins.'
		);
		expect(warn).toHaveBeenCalledTimes(6);
		expect(log).toHaveBeenCalledWith('Registered 6 plugin report declaration(s).');
	});

	it('logs nothing when no loaded plugin declares reports', () => {
		bootWith(AcmeNotesPlugin);

		expect(warn).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
	});
});
