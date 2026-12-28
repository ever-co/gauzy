/**
 * The ports the platform's reminders answer, as this installation binds them: one service under both tokens, visible
 * to every module. Each package `plugin-composition.ts` joins is replaced by a stub, so the spec measures the bindings.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Type } from '@nestjs/common';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';

const SOURCE = readFileSync(join(__dirname, 'plugin-composition.ts'), 'utf8');
const PACKAGES = Array.from(SOURCE.matchAll(/from '(@gauzy\/plugin-[^']+)'/g), (match) => match[1]);

class ReminderService {}
class RemindersModule {}

type Composition = typeof import('./plugin-composition');
type Ports = typeof import('../../../packages/core/src/lib/reminder');

function load(): { module: Type; ports: Ports } {
	let loaded: { module: Type; ports: Ports } | undefined;
	jest.isolateModules(() => {
		const stub = () =>
			new Proxy(
				{},
				{
					get: (_target, name) =>
						class Stub {
							static of = name;
						}
				}
			);
		for (const name of PACKAGES) {
			jest.doMock(name, stub);
		}
		jest.doMock('@gauzy/plugin-task-automations', () => ({ ReminderService, RemindersModule }));
		const ports: Ports = jest.requireActual('../../../packages/core/src/lib/reminder');
		jest.doMock('@gauzy/core', () => ({
			...ports,
			PaymentInstrumentModule: class PaymentInstrumentModule {},
			PaymentInstrumentEligibilityService: class PaymentInstrumentEligibilityService {}
		}));
		const composition: Composition = require('./plugin-composition');
		loaded = { module: composition.PluginCompositionModule, ports };
	});
	return loaded as { module: Type; ports: Ports };
}

describe('PluginCompositionModule: reminders', () => {
	const { module, ports } = load();
	const metadata = (key: string): unknown[] => Reflect.getMetadata(key, module) ?? [];

	it.each(['REMINDERS', 'WORKFLOW_REMINDERS'] as const)('answers %s with the one reminder service', (port) => {
		expect(metadata(MODULE_METADATA.PROVIDERS)).toContainEqual({
			provide: ports[port],
			useExisting: ReminderService
		});
		expect(metadata(MODULE_METADATA.EXPORTS)).toContain(ports[port]);
	});

	it('imports the module that exports the service, and reaches every module of the installation', () => {
		expect(metadata(MODULE_METADATA.IMPORTS)).toContain(RemindersModule);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, module)).toBe(true);
	});
});
