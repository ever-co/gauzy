import { Logger } from '@nestjs/common';
import { defineConfig, resetConfig } from '@gauzy/config';
import { GauzyCorePlugin } from '@gauzy/plugin';
import { PluginSettingRegistry } from './plugin-contribution.registry';

/**
 * Which stored values of a declared setting decode to a value of their own (`isDecodable`), and that `decode` answers
 * the declared default for every other one: `TenantSettingService.resolve` reports such a value as the default.
 */
@GauzyCorePlugin({
	settings: [
		{ key: 'acme.orderLimits', type: 'json', default: { openOrders: 10 } },
		{ key: 'acme.reminderDays', type: 'number', default: 3 },
		{ key: 'acme.channels', type: 'string[]', default: [] }
	]
})
class AcmeSettingsPlugin {}

describe('PluginSettingRegistry.isDecodable', () => {
	let registry: PluginSettingRegistry;

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await defineConfig({ plugins: [AcmeSettingsPlugin] });
		registry = new PluginSettingRegistry();
		registry.onModuleInit();
	});

	afterAll(() => {
		resetConfig();
		jest.restoreAllMocks();
	});

	it.each<[string, string | null | undefined, boolean, unknown]>([
		['acme.orderLimits', '{"openOrders":20}', true, { openOrders: 20 }],
		['acme.orderLimits', '{"openOrders":', false, { openOrders: 10 }],
		['acme.orderLimits', '', false, { openOrders: 10 }],
		['acme.orderLimits', null, false, { openOrders: 10 }],
		['acme.orderLimits', undefined, false, { openOrders: 10 }],
		['acme.reminderDays', '5', true, 5],
		['acme.reminderDays', '', false, 3],
		['acme.channels', 'web, shop', true, ['web', 'shop']],
		['acme.undeclared', 'as stored', true, 'as stored']
	])('%s stored as %j: decodable %s, decoded to %j', (key, raw, decodable, decoded) => {
		expect(registry.isDecodable(key, raw)).toBe(decodable);
		expect(registry.decode(key, raw)).toEqual(decoded);
	});
});
