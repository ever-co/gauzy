jest.mock('@gauzy/config', () => ({ getConfig: jest.fn() }));

import { Logger, Type } from '@nestjs/common';
import { getConfig } from '@gauzy/config';
import {
	GauzyCorePlugin,
	registerImportProfiles,
	registerMergeParticipants,
	registerMigrationToolkits
} from '@gauzy/plugin';
import { PluginDataExchangeRegistry } from './plugin-data-exchange.registry';

@GauzyCorePlugin({
	dataExchange: {
		importProfiles: registerImportProfiles([{ key: 'accounting.chart' }, { key: 'accounting.journals' }]),
		migrationToolkits: registerMigrationToolkits([{ key: 'accounting.opening' }]),
		mergeParticipants: registerMergeParticipants([{ key: 'accounting.ledger-lines' }])
	}
})
class AcmeAccountingPlugin {}

@GauzyCorePlugin({
	dataExchange: () => ({
		importProfiles: registerImportProfiles([{ key: 'stock.items' }, { key: 'accounting.chart' }]),
		migrationToolkits: registerMigrationToolkits([{ key: 'stock.starter' }]),
		mergeParticipants: registerMergeParticipants([{ key: 'stock.movements' }])
	})
})
class AcmeStockPlugin {}

@GauzyCorePlugin({ settings: [{ key: 'notes.pageSize', type: 'number', default: 20 }] })
class AcmeNotesPlugin {}

function bootWith(...plugins: Type<unknown>[]): PluginDataExchangeRegistry {
	(getConfig as jest.Mock).mockReturnValue({ plugins });
	const registry = new PluginDataExchangeRegistry();
	registry.onModuleInit();
	return registry;
}

describe('PluginDataExchangeRegistry', () => {
	let warn: jest.SpyInstance;
	let log: jest.SpyInstance;

	beforeEach(() => {
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('is inert when no loaded plugin declares anything to the data exchange layer', () => {
		const registry = bootWith(AcmeNotesPlugin);

		expect(registry.importProfiles()).toEqual([]);
		expect(registry.migrationToolkits()).toEqual([]);
		expect(registry.mergeParticipants()).toEqual([]);
		expect(registry.importProfile('accounting.chart')).toBeUndefined();
		expect(registry.report()).toEqual({ accepted: [], refused: [] });
		expect(warn).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
	});

	it('unions the declarations of two plugins, the function form included', () => {
		const registry = bootWith(AcmeAccountingPlugin, AcmeStockPlugin);

		expect(registry.importProfiles().map((profile) => profile.key)).toEqual([
			'accounting.chart',
			'accounting.journals',
			'stock.items'
		]);
		expect(registry.migrationToolkits().map((toolkit) => toolkit.key)).toEqual([
			'accounting.opening',
			'stock.starter'
		]);
		expect(registry.mergeParticipants().map((participant) => participant.key)).toEqual([
			'accounting.ledger-lines',
			'stock.movements'
		]);
		expect(registry.migrationToolkit('stock.starter')).toEqual({ key: 'stock.starter' });
		expect(registry.mergeParticipant('stock.movements')).toEqual({ key: 'stock.movements' });
		expect(log).toHaveBeenCalledWith('Registered 7 plugin data exchange declaration(s).');
	});

	it('refuses a duplicate key, keeps the first declaration and lists the refusal', () => {
		const registry = bootWith(AcmeAccountingPlugin, AcmeStockPlugin);

		expect(registry.report().refused).toEqual([
			{
				kind: 'dataExchange.importProfiles',
				key: 'accounting.chart',
				plugin: 'AcmeStockPlugin',
				reason: 'DUPLICATE_KEY',
				heldBy: 'AcmeAccountingPlugin'
			}
		]);
		expect(registry.report().accepted).toContainEqual({
			kind: 'dataExchange.importProfiles',
			key: 'accounting.chart',
			plugin: 'AcmeAccountingPlugin'
		});
		expect(warn).toHaveBeenCalledTimes(1);
	});
});
