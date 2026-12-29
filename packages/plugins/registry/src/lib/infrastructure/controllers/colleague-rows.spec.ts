/**
 * The subscription and tenant plugin reads ask for `PLUGIN_VIEW`, which every role holds, and answered the whole user
 * row of the subscriber, of the approver and of each allowed or denied user. Whoever may list a plugin's users still
 * reads them; anyone else reads a colleague's name and avatar.
 */
const mockContext = { permissions: [] as string[] };

jest.mock('@gauzy/core', () => ({
	PermissionGuard: class {},
	TenantPermissionGuard: class {},
	Permissions: () => () => undefined,
	ReservedKeyValidationPipe: class {},
	UUIDValidationPipe: class {},
	RequestContext: {
		currentTenantId: () => 'tenant-1',
		currentOrganizationId: () => 'organization-1',
		currentUserId: () => 'user-1',
		hasPermission: (permission: string) => mockContext.permissions.includes(permission),
		hasAnyPermission: (permissions: string[]) =>
			permissions.some((permission) => mockContext.permissions.includes(permission))
	}
}));

function mockQueries() {
	return new Proxy({} as Record<string, unknown>, { get: (cache, name: string) => (cache[name] ??= class {}) });
}
jest.mock('../../application', () => mockQueries());
jest.mock('../../application/plugin-tenant', () => ({}));
jest.mock('../../application/plugin-tenant/commands', () => mockQueries());
jest.mock('../../application/plugin-tenant/queries', () => mockQueries());
jest.mock('../../core', () => ({ PluginOwnerGuard: class {} }));
jest.mock('../../domain', () => ({ PluginSetting: class {}, PluginSettingService: class {}, PluginSubscription: class {} }));
jest.mock('../../shared', () => mockQueries());
jest.mock('../../shared/dto', () => mockQueries());

import { PermissionsEnum } from '@gauzy/contracts';
import { PluginSubscriptionController } from './plugin-subscription.controller';
import { PluginTenantController } from './plugin-tenant.controller';
import { UserPluginAssignmentController } from './plugin-user-assignment.controller';

function userRow(id: string) {
	return {
		id,
		name: 'Ada Lovelace',
		firstName: 'Ada',
		lastName: 'Lovelace',
		imageUrl: 'https://cdn.example.com/ada.png',
		email: 'ada@example.com',
		phoneNumber: '+44 20 7946 0000',
		lastLoginAt: '2026-10-23T08:00:00Z'
	};
}

function publicRow(id: string) {
	const { name, firstName, lastName, imageUrl } = userRow(id);
	return { id, name, firstName, lastName, imageUrl };
}

const subscription = () => ({ id: 'subscription-1', subscriber: userRow('user-2') });
const tenantPlugin = () => ({
	id: 'plugin-tenant-1',
	approvedBy: userRow('user-3'),
	allowedUsers: [userRow('user-1'), userRow('user-2')],
	deniedUsers: [userRow('user-4')]
});
const page = <T>(item: T) => ({ items: [item], total: 1 });
const answering = (answer: unknown) => ({ execute: jest.fn(async () => answer) }) as never;
const noCommands = {} as never;

/** Every read that answers these rows, with one record in the shape its query gives. */
const SUBSCRIPTION_READS: Array<[string, () => Promise<unknown>]> = [
	[
		'the subscriptions of a plugin',
		() => new PluginSubscriptionController(noCommands, answering([subscription()])).findAll('plugin-1', {} as never)
	],
	[
		'the active subscription of a plugin',
		() =>
			new PluginSubscriptionController(noCommands, answering(subscription())).findAll(
				'plugin-1',
				{} as never,
				undefined,
				undefined,
				true
			)
	],
	[
		'the current subscription',
		() => new PluginSubscriptionController(noCommands, answering(subscription())).getCurrentSubscription('plugin-1')
	],
	[
		'one subscription',
		() => new PluginSubscriptionController(noCommands, answering(subscription())).findOne('subscription-1')
	]
];
const TENANT_PLUGIN_READS: Array<[string, () => Promise<unknown>]> = [
	['all tenant plugins', () => new PluginTenantController(noCommands, answering([tenantPlugin()])).findAll({} as never)],
	[
		'the tenant plugins of a plugin',
		() => new PluginTenantController(noCommands, answering(page(tenantPlugin()))).findByPlugin('plugin-1')
	],
	[
		'the tenant plugins of a tenant',
		() => new PluginTenantController(noCommands, answering(page(tenantPlugin()))).findByTenant('tenant-1')
	],
	[
		'one tenant plugin',
		() => new PluginTenantController(noCommands, answering(tenantPlugin())).findOne('plugin-tenant-1')
	],
	[
		'the plugins of a user',
		() =>
			new UserPluginAssignmentController(answering(page(tenantPlugin()))).getUserPluginAssignments('user-2')
	]
];

function firstRecord(answer: unknown) {
	const list = Array.isArray(answer) ? answer : (answer as { items?: unknown[] }).items;
	return (list ? list[0] : answer) as Record<string, unknown>;
}

describe('the people in the plugin reads every role may make', () => {
	beforeEach(() => {
		mockContext.permissions = [PermissionsEnum.PLUGIN_VIEW];
	});

	it.each(SUBSCRIPTION_READS)('shows the subscriber by name and avatar in %s', async (_name, read) => {
		expect(firstRecord(await read()).subscriber).toEqual(publicRow('user-2'));
	});

	it.each(TENANT_PLUGIN_READS)('shows colleagues by name and avatar in %s', async (_name, read) => {
		const record = firstRecord(await read());

		expect(record.approvedBy).toEqual(publicRow('user-3'));
		expect(record.allowedUsers).toEqual([userRow('user-1'), publicRow('user-2')]);
		expect(record.deniedUsers).toEqual([publicRow('user-4')]);
	});

	it.each([PermissionsEnum.PLUGIN_CONFIGURE, PermissionsEnum.PLUGIN_ASSIGN_ACCESS])(
		'keeps the whole rows for a holder of %s',
		async (permission) => {
			mockContext.permissions = [PermissionsEnum.PLUGIN_VIEW, permission];

			for (const [, read] of SUBSCRIPTION_READS) {
				expect(firstRecord(await read()).subscriber).toEqual(userRow('user-2'));
			}
			for (const [, read] of TENANT_PLUGIN_READS) {
				expect(firstRecord(await read())).toEqual(tenantPlugin());
			}
		}
	);

	it('answers nothing for a user with no subscription, as before', async () => {
		const controller = new PluginSubscriptionController(noCommands, answering(null));

		expect(await controller.getCurrentSubscription('plugin-1')).toBeNull();
	});
});
