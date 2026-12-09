jest.mock('@gauzy/config', () => ({ getConfig: jest.fn() }));

import { Logger, Type } from '@nestjs/common';
import { getConfig } from '@gauzy/config';
import { SyncDirection } from '@gauzy/contracts';
import { GauzyCorePlugin } from '@gauzy/plugin';
import { PluginContributionModule } from './plugin-contribution.module';
import { PluginIntegrationRegistry } from './plugin-integration.registry';

@GauzyCorePlugin({
	connectors: [
		{
			key: 'acme-contacts',
			name: 'Acme contacts',
			version: '1.0.0',
			entities: [{ entity: 'contact', direction: SyncDirection.BOTH }]
		}
	],
	eventTypes: [{ key: 'acme.contact.merged', description: 'Two contacts were merged.' }],
	inboundHandlers: [{ key: 'acme.contact-intake', label: 'Contact intake' }]
})
class AcmeContactsPlugin {}

@GauzyCorePlugin({
	connectors: () => [{ key: 'acme-shop', name: 'Acme shop', version: '2.1.0' }],
	eventTypes: () => [
		{ key: 'acme.order.placed', version: '2' },
		{ key: 'acme.contact.merged', description: 'Declared twice.' }
	],
	inboundHandlers: () => [{ key: 'acme.order-intake', label: 'Order intake', featureKey: 'FEATURE_ORDER' }]
})
class AcmeShopPlugin {}

@GauzyCorePlugin({ settings: [{ key: 'notes.pageSize', type: 'number', default: 20 }] })
class AcmeNotesPlugin {}

function bootWith(...plugins: Type<unknown>[]): PluginIntegrationRegistry {
	(getConfig as jest.Mock).mockReturnValue({ plugins });
	const registry = new PluginIntegrationRegistry();
	registry.onModuleInit();
	return registry;
}

describe('PluginIntegrationRegistry', () => {
	let warn: jest.SpyInstance;
	let log: jest.SpyInstance;

	beforeEach(() => {
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('is inert when no loaded plugin declares a connector, an event type or an inbound handler', () => {
		const registry = bootWith(AcmeNotesPlugin);

		expect(registry.connectors()).toEqual([]);
		expect(registry.eventTypes()).toEqual([]);
		expect(registry.inboundHandlers()).toEqual([]);
		expect(registry.connector('acme-contacts')).toBeUndefined();
		expect(registry.report()).toEqual({ accepted: [], refused: [] });
		expect(warn).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
	});

	it('collects the three kinds from every plugin, the function form included', () => {
		const registry = bootWith(AcmeContactsPlugin, AcmeShopPlugin);

		expect(registry.connectors().map((connector) => connector.key)).toEqual(['acme-contacts', 'acme-shop']);
		expect(registry.eventTypes().map((eventType) => eventType.key)).toEqual([
			'acme.contact.merged',
			'acme.order.placed'
		]);
		expect(registry.inboundHandlers().map((handler) => handler.key)).toEqual([
			'acme.contact-intake',
			'acme.order-intake'
		]);
		expect(registry.connector('acme-contacts').entities).toEqual([{ entity: 'contact', direction: 'BOTH' }]);
		expect(registry.eventType('acme.order.placed')).toEqual({ key: 'acme.order.placed', version: '2' });
		expect(registry.inboundHandler('acme.order-intake').featureKey).toBe('FEATURE_ORDER');
		expect(log).toHaveBeenCalledWith('Registered 6 plugin integration declaration(s).');
	});

	it('refuses an event type another plugin already declares, keeps the first and lists the refusal', () => {
		const registry = bootWith(AcmeContactsPlugin, AcmeShopPlugin);

		expect(registry.eventType('acme.contact.merged').description).toBe('Two contacts were merged.');
		expect(registry.report().refused).toEqual([
			{
				kind: 'eventTypes',
				key: 'acme.contact.merged',
				plugin: 'AcmeShopPlugin',
				reason: 'DUPLICATE_KEY',
				heldBy: 'AcmeContactsPlugin'
			}
		]);
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('is provided and exported by the plugin contributions module', () => {
		const providers: unknown[] = Reflect.getMetadata('providers', PluginContributionModule);
		const exported: unknown[] = Reflect.getMetadata('exports', PluginContributionModule);

		expect(providers).toContain(PluginIntegrationRegistry);
		expect(exported).toContain(PluginIntegrationRegistry);
	});
});
