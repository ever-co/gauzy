/**
 * Each plugin named here is a full Nest module graph — entities, a BullMQ host, providers — and this
 * file needs nothing but the class identity and the prerequisites it declares, so a stub stands in for
 * each of them.
 *
 * **Each stub carries the `dependsOn` its real plugin declares**, because the list is passed through
 * `resolvePluginLoadOrder` — the real one, from `@gauzy/plugin` — and a stub that declared nothing would
 * let this suite pass with a prerequisite missing. The declarations are copied from the plugin classes
 * (`order.plugin.ts`, `cart.plugin.ts`, `inventory.plugin.ts`); `worker-composition.spec.ts` checks the
 * same list against the real classes and their real module graphs.
 */
jest.mock('@gauzy/plugin-docs', () => ({ DocsPlugin: class DocsPlugin {} }));
jest.mock('@gauzy/plugin-admin-console', () => ({ AdminConsoleSchedulePlugin: class AdminConsoleSchedulePlugin {} }));
// The Ever Works integration keeps its real switch (the function the list calls), with a stub class.
jest.mock('@gauzy/plugin-integration-ever-works', () => ({
	IntegrationEverWorksPlugin: class IntegrationEverWorksPlugin {},
	isEverWorksEnabled: jest.requireActual('../../../packages/plugins/integration-ever-works/src/lib/ever-works-enabled')
		.isEverWorksEnabled
}));
// The Inbox, likewise: its real switch, a stub class.
jest.mock('@gauzy/plugin-inbox', () => ({
	InboxPlugin: class InboxPlugin {},
	InboxDeliveryPlugin: class InboxDeliveryPlugin {},
	InboxEmailPlugin: class InboxEmailPlugin {},
	isInboxEnabled: jest.requireActual('../../../packages/plugins/inbox/src/lib/inbox-enabled').isInboxEnabled,
	isInboxNotificationEmailEnabled: jest.requireActual('../../../packages/plugins/inbox/src/lib/inbox-enabled')
		.isInboxNotificationEmailEnabled,
	isInboxWebPushEnabled: jest.requireActual('../../../packages/plugins/inbox/src/lib/inbox-enabled').isInboxWebPushEnabled,
	isInboxEmailEnabled: () => false
}));
// The email providers the delivery sends through: stubs with their switches off (the list reads them only with the delivery on).
jest.mock('@gauzy/plugin-email-provider-resend', () => ({ EmailProviderResendPlugin: class EmailProviderResendPlugin {}, isResendEnabled: () => false }));
jest.mock('@gauzy/plugin-email-provider-postmark', () => ({ EmailProviderPostmarkPlugin: class EmailProviderPostmarkPlugin {}, isPostmarkEnabled: () => false }));
jest.mock('@gauzy/plugin-email-provider-mailgun', () => ({ EmailProviderMailgunPlugin: class EmailProviderMailgunPlugin {}, isMailgunEnabled: () => false }));
jest.mock('@gauzy/plugin-email-provider-sendgrid', () => ({ EmailProviderSendGridPlugin: class EmailProviderSendGridPlugin {}, isSendGridEnabled: () => false }));
jest.mock('@gauzy/plugin-email-provider-ses', () => ({ EmailProviderSesPlugin: class EmailProviderSesPlugin {}, isSesEnabled: () => false }));
// Task automations: their real switch, a stub class (the worker hosts the schedule half only).
jest.mock('@gauzy/plugin-task-automations', () => ({
	TaskAutomationsSchedulePlugin: class TaskAutomationsSchedulePlugin {},
	isTaskAutomationsEnabled: jest.requireActual('../../../packages/plugins/task-automations/src/lib/task-automations-enabled')
		.isTaskAutomationsEnabled
}));
// AI agents: their real switch, a stub class (the worker hosts the schedule half only).
jest.mock('@gauzy/plugin-ai-agents', () => ({
	AiAgentsSchedulePlugin: class AiAgentsSchedulePlugin {},
	isAiAgentsEnabled: jest.requireActual('../../../packages/plugins/ai-agents/src/lib/ai-agents-enabled')
		.isAiAgentsEnabled
}));
jest.mock('@gauzy/plugin-catalog', () => ({ CatalogPlugin: class CatalogPlugin {} }));
jest.mock('@gauzy/plugin-pricing', () => ({ PricingPlugin: class PricingPlugin {} }));
jest.mock('@gauzy/plugin-tax', () => ({ TaxPlugin: class TaxPlugin {} }));
jest.mock('@gauzy/plugin-inventory', () => {
	class InventoryPlugin {}
	Reflect.defineMetadata('dependsOn', ['@gauzy/plugin-catalog'], InventoryPlugin);
	return { InventoryPlugin };
});
jest.mock('@gauzy/plugin-cart', () => {
	const { CatalogPlugin } = jest.requireMock('@gauzy/plugin-catalog');
	const { PricingPlugin } = jest.requireMock('@gauzy/plugin-pricing');
	const { InventoryPlugin } = jest.requireMock('@gauzy/plugin-inventory');
	class CartPlugin {}
	Reflect.defineMetadata('dependsOn', [CatalogPlugin, PricingPlugin, InventoryPlugin], CartPlugin);
	return { CartPlugin };
});
jest.mock('@gauzy/plugin-order', () => {
	const { PricingPlugin } = jest.requireMock('@gauzy/plugin-pricing');
	const { TaxPlugin } = jest.requireMock('@gauzy/plugin-tax');
	class OrderPlugin {}
	Reflect.defineMetadata('dependsOn', [PricingPlugin, TaxPlugin], OrderPlugin);
	return { OrderPlugin };
});

// `Reflect.defineMetadata` in the stubs above needs the polyfill before any of them is evaluated.
import 'reflect-metadata';
import { resolvePluginLoadOrder } from '@gauzy/plugin';
import { AdminConsoleSchedulePlugin } from '@gauzy/plugin-admin-console';
import { CartPlugin } from '@gauzy/plugin-cart';
import { CatalogPlugin } from '@gauzy/plugin-catalog';
import { DocsPlugin } from '@gauzy/plugin-docs';
import { IntegrationEverWorksPlugin } from '@gauzy/plugin-integration-ever-works';
import { InventoryPlugin } from '@gauzy/plugin-inventory';
import { OrderPlugin } from '@gauzy/plugin-order';
import { PricingPlugin } from '@gauzy/plugin-pricing';
import { TaxPlugin } from '@gauzy/plugin-tax';
import { plugins } from './plugins';

/** Where a plugin sits in the list the worker registers. */
const positionOf = (plugin: unknown): number => plugins.indexOf(plugin as never);

describe('worker plugins', () => {
	it('registers the Documents plugin so the docs-processing queue is drained here', () => {
		expect(plugins).toContain(DocsPlugin);
	});

	it('registers the cart, because this is the process a schedule fires in', () => {
		// A `@ScheduledJob` registers only where the scheduler root is enabled, and the API registers
		// it disabled on purpose — it hosts the queues and the workers, and this process fires the
		// schedules. The cart's expiry and abandonment passes are loaded by its own plugin, so a cart
		// plugin that is not hosted here contributes its worker and never its cron.
		expect(plugins).toContain(CartPlugin);
	});

	it('registers the order, whose two sweeps are the only thing that repairs a stale status or frees a slot', () => {
		// The same rule, and it was nearly walked into: both entries are ordinary providers of the
		// order module rather than a queue registration, so they are discovered wherever the plugin is
		// loaded — and the API loads it while skipping every schedule. A plugin hosted only by the API
		// therefore contributes nothing to the schedule at all, and every piece still looks healthy.
		expect(plugins).toContain(OrderPlugin);
	});

	it('hosts the pricing and tax plugins before the order, whose module imports both of theirs', () => {
		// The defect this pins: the order was listed alone, its module imported `PricingModule` and
		// `TaxModule`, and each of those registers repositories for tables only a LISTED plugin hands to
		// the ORM — so MikroORM refused `PricePreference` while the container was being built and the
		// worker never booted, taking the documents pipeline and every sweep down with it.
		expect(plugins).toContain(PricingPlugin);
		expect(plugins).toContain(TaxPlugin);
		expect(positionOf(PricingPlugin)).toBeLessThan(positionOf(OrderPlugin));
		expect(positionOf(TaxPlugin)).toBeLessThan(positionOf(OrderPlugin));
	});

	it('hosts every prerequisite the cart declares, ahead of the cart', () => {
		for (const prerequisite of [CatalogPlugin, PricingPlugin, InventoryPlugin]) {
			expect(plugins).toContain(prerequisite);
			expect(positionOf(prerequisite)).toBeLessThan(positionOf(CartPlugin));
		}

		// The inventory names the catalog by package rather than by class; the resolver reads both.
		expect(positionOf(CatalogPlugin)).toBeLessThan(positionOf(InventoryPlugin));
	});

	it('is the list the load-order resolver accepts, so a missing prerequisite is refused rather than booted', () => {
		// The list is ordered by `resolvePluginLoadOrder` where it is declared; resolving it again is a
		// no-op, which is what says it is already in dependency order.
		expect(resolvePluginLoadOrder(plugins)).toEqual(plugins);

		// The control: the same resolver refuses the list this file used to export, naming the plugin and
		// what it lacks — which is the message an operator now gets instead of a MikroORM metadata error.
		expect(() => resolvePluginLoadOrder([DocsPlugin, CartPlugin, OrderPlugin] as never)).toThrow(
			/requires CatalogPlugin/
		);
		expect(() =>
			resolvePluginLoadOrder([CatalogPlugin, PricingPlugin, InventoryPlugin, CartPlugin, OrderPlugin] as never)
		).toThrow(/Plugin OrderPlugin requires TaxPlugin/);
	});

	it("hosts the administration console's worker half whatever the switches, as the API always loads the console", () => {
		// This is the process whose scheduler runs the jobs: an operator's pause holds and a "run now" is taken only
		// where the console's half is hosted, so a worker without it would leave every request pending.
		expect(plugins).toContain(AdminConsoleSchedulePlugin);
		expect(plugins.filter((plugin) => plugin === AdminConsoleSchedulePlugin)).toHaveLength(1);
	});

	it('lists each plugin once, so no queue is registered twice in one process', () => {
		// Control: registering a plugin twice starts its BullMQ workers twice, which is two consumers
		// competing for the same jobs rather than one.
		expect(new Set(plugins).size).toBe(plugins.length);
	});

	describe('the Ever Works integration, behind EVER_WORKS_ENABLED', () => {
		/** The list as the worker builds it with `value` as the switch (the module is evaluated afresh). */
		function listWith(value: string | undefined): unknown[] {
			const saved = process.env['EVER_WORKS_ENABLED'];
			if (value === undefined) delete process.env['EVER_WORKS_ENABLED'];
			else process.env['EVER_WORKS_ENABLED'] = value;
			const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
			try {
				let list: unknown[] = [];
				jest.isolateModules(() => {
					// eslint-disable-next-line @typescript-eslint/no-var-requires
					list = require('./plugins').plugins;
				});
				return list;
			} finally {
				warn.mockRestore();
				if (saved === undefined) delete process.env['EVER_WORKS_ENABLED'];
				else process.env['EVER_WORKS_ENABLED'] = saved;
			}
		}

		const hasEverWorks = (list: unknown[]) =>
			list.some((plugin) => (plugin as { name?: string })?.name === IntegrationEverWorksPlugin.name);

		it.each([
			['unset (the default)', undefined, false],
			['false', 'false', false],
			['TRUE', 'TRUE', false],
			['1', '1', false],
			['true', 'true', true]
		])('%s: hosted %s', (_name, value, hosted) => {
			expect(hasEverWorks(listWith(value))).toBe(hosted);
		});

		it('is not in the list this file exports by default, so the worker is unchanged', () => {
			expect(plugins).not.toContain(IntegrationEverWorksPlugin);
		});

		it('switched on, it is hosted after every other plugin and the list still resolves', () => {
			const list = listWith('true');
			expect(hasEverWorks(list)).toBe(true);
			expect(list.length).toBe(listWith(undefined).length + 1);
		});
	});
	// Hosted whenever it is on, for its own schedule (the recovery sweep of the notification filing), whatever else is.
	describe('the Inbox, hosted whenever GAUZY_INBOX_ENABLED is exactly true', () => {
		/** The list with both switches as stated (the module is evaluated afresh). */
		function listWith(everWorks: string | undefined, inbox: string | undefined): unknown[] {
			const saved = { EVER_WORKS_ENABLED: process.env['EVER_WORKS_ENABLED'], GAUZY_INBOX_ENABLED: process.env['GAUZY_INBOX_ENABLED'] };
			const set = (key: keyof typeof saved, value: string | undefined) =>
				value === undefined ? delete process.env[key] : (process.env[key] = value);
			set('EVER_WORKS_ENABLED', everWorks);
			set('GAUZY_INBOX_ENABLED', inbox);
			const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
			try {
				let list: unknown[] = [];
				jest.isolateModules(() => {
					// eslint-disable-next-line @typescript-eslint/no-var-requires
					list = require('./plugins').plugins;
				});
				return list;
			} finally {
				warn.mockRestore();
				set('EVER_WORKS_ENABLED', saved.EVER_WORKS_ENABLED);
				set('GAUZY_INBOX_ENABLED', saved.GAUZY_INBOX_ENABLED);
			}
		}

		const hasInbox = (list: unknown[]) => list.some((plugin) => (plugin as { name?: string })?.name === 'InboxPlugin');

		it.each([
			['both off (the default)', undefined, undefined, false],
			['the Inbox only', undefined, 'true', true],
			['Ever Works only', 'true', undefined, false],
			['both on', 'true', 'true', true],
			['Ever Works on, the Inbox TRUE', 'true', 'TRUE', false]
		])('%s: hosted %s', (_name, everWorks, inbox, hosted) => {
			expect(hasInbox(listWith(everWorks, inbox))).toBe(hosted);
		});
	});

	describe('the task automations’ schedule, hosted only when GAUZY_TASK_AUTOMATIONS_ENABLED is exactly true', () => {
		function listWith(value: string | undefined): unknown[] {
			const saved = process.env['GAUZY_TASK_AUTOMATIONS_ENABLED'];
			if (value === undefined) delete process.env['GAUZY_TASK_AUTOMATIONS_ENABLED'];
			else process.env['GAUZY_TASK_AUTOMATIONS_ENABLED'] = value;
			const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
			try {
				let list: unknown[] = [];
				jest.isolateModules(() => {
					// eslint-disable-next-line @typescript-eslint/no-var-requires
					list = require('./plugins').plugins;
				});
				return list;
			} finally {
				warn.mockRestore();
				if (saved === undefined) delete process.env['GAUZY_TASK_AUTOMATIONS_ENABLED'];
				else process.env['GAUZY_TASK_AUTOMATIONS_ENABLED'] = saved;
			}
		}

		const hasSchedule = (list: unknown[]) =>
			list.some((plugin) => (plugin as { name?: string })?.name === 'TaskAutomationsSchedulePlugin');

		it.each([
			['unset (the default)', undefined, false],
			['false', 'false', false],
			['true', 'true', true],
			['TRUE', 'TRUE', false]
		])('%s: hosted %s', (_name, value, hosted) => {
			expect(hasSchedule(listWith(value))).toBe(hosted);
		});
	});

	describe('the AI agents’ schedule half, hosted only when GAUZY_AI_AGENTS_ENABLED is exactly true', () => {
		const namesWith = (value: string | undefined): string[] => {
			const saved = process.env['GAUZY_AI_AGENTS_ENABLED'];
			if (value === undefined) delete process.env['GAUZY_AI_AGENTS_ENABLED'];
			else process.env['GAUZY_AI_AGENTS_ENABLED'] = value;
			const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
			try {
				let list: Array<{ name: string }> = [];
				jest.isolateModules(() => {
					// eslint-disable-next-line @typescript-eslint/no-var-requires
					list = require('./plugins').plugins;
				});
				return list.map((plugin) => plugin.name);
			} finally {
				warn.mockRestore();
				if (saved === undefined) delete process.env['GAUZY_AI_AGENTS_ENABLED'];
				else process.env['GAUZY_AI_AGENTS_ENABLED'] = saved;
			}
		};

		it.each([
			['unset (the default)', undefined, false],
			['empty', '', false],
			['false', 'false', false],
			['true', 'true', true],
			['TRUE', 'TRUE', false],
			['1', '1', false]
		])('%s: hosted %s', (_name, value, hosted) => {
			expect(namesWith(value).includes('AiAgentsSchedulePlugin')).toBe(hosted);
		});

		it('adds that half and nothing else to the list', () => {
			const off = namesWith(undefined);
			const on = namesWith('true');
			expect(on.filter((name) => name !== 'AiAgentsSchedulePlugin')).toEqual(off);
			expect(on).toHaveLength(off.length + 1);
		});
	});
});
