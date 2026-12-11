jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	FeatureService: class FeatureService {},
	InviteLifecycleService: class InviteLifecycleService {}
}));
jest.mock('@gauzy/config', () => ({ getConfig: () => ({ plugins: [] }) }));

import { Logger } from '@nestjs/common';
import {
	IMikroOrmOutsideRequest,
	mikroOrmOutsideRequest
} from '@gauzy/core/src/lib/core/testing/mikro-orm-outside-request';
import { AdminConsoleFeatures } from '../admin-console.features';
import {
	ADMIN_INVITATIONS_FIRST_PASS_MS,
	ADMIN_INVITATIONS_PASS_MS,
	AdminInvitationsPass
} from './admin-invitations.pass';

const ACME = { tenantId: 'tenant-acme', organizationId: 'organization-acme' };
const ACME_WEST = { tenantId: 'tenant-acme', organizationId: 'organization-acme-west' };
const NOW = new Date('2026-12-08T10:00:00.000Z');

function build(options: { tenants?: string[]; consoleOff?: string[] } = {}, orm?: unknown) {
	const calls: string[] = [];
	const usage = { tenantIdsUsingConsole: jest.fn(async () => options.tenants ?? []) };
	const features = {
		isFeatureEnabledIn: jest.fn(
			async (_flag: unknown, scope: { organizationId: string }) =>
				!(options.consoleOff ?? []).includes(scope.organizationId)
		)
	};
	const invitations = {
		scopesWithPendingInvitations: jest.fn(async () => [ACME, ACME_WEST]),
		expireLapsed: jest.fn(async (scope: { organizationId: string }) => {
			calls.push(`expire ${scope.organizationId}`);
			return 0;
		}),
		remindAtHalfLife: jest.fn(async (scope: { organizationId: string }) => {
			calls.push(`remind ${scope.organizationId}`);
			return 0;
		})
	};
	const pass = new AdminInvitationsPass(usage as never, features as never, invitations as never, orm as never);
	return { pass, usage, features, invitations, calls };
}

describe('AdminInvitationsPass', () => {
	beforeEach(() => {
		for (const level of ['log', 'warn', 'debug'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
		}
	});

	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it('reads nothing more while no tenant uses the console', async () => {
		const { pass, invitations, features } = build();

		await pass.followUp(NOW);

		expect(invitations.scopesWithPendingInvitations).not.toHaveBeenCalled();
		expect(features.isFeatureEnabledIn).not.toHaveBeenCalled();
		expect(invitations.expireLapsed).not.toHaveBeenCalled();
		expect(invitations.remindAtHalfLife).not.toHaveBeenCalled();
	});

	it('expires then reminds the invitations of each organization with the console on, and leaves the others alone', async () => {
		const { pass, invitations, features, calls } = build({
			tenants: ['tenant-acme'],
			consoleOff: [ACME_WEST.organizationId]
		});

		await pass.followUp(NOW);

		expect(invitations.scopesWithPendingInvitations).toHaveBeenCalledWith(['tenant-acme']);
		expect(features.isFeatureEnabledIn).toHaveBeenCalledWith(AdminConsoleFeatures.ADMIN_CONSOLE, ACME);
		expect(features.isFeatureEnabledIn).toHaveBeenCalledWith(AdminConsoleFeatures.ADMIN_CONSOLE, ACME_WEST);
		expect(calls).toEqual([`expire ${ACME.organizationId}`, `remind ${ACME.organizationId}`]);
		expect(invitations.expireLapsed).toHaveBeenCalledWith(ACME, NOW);
		expect(invitations.remindAtHalfLife).toHaveBeenCalledWith(ACME, NOW);
	});

	it('runs a first pass a minute after boot, then every hour, and none after shutdown', async () => {
		jest.useFakeTimers();
		const { pass, usage } = build({ tenants: ['tenant-acme'] });

		pass.onApplicationBootstrap();
		await jest.advanceTimersByTimeAsync(ADMIN_INVITATIONS_FIRST_PASS_MS);
		expect(usage.tenantIdsUsingConsole).toHaveBeenCalledTimes(1);

		await jest.advanceTimersByTimeAsync(ADMIN_INVITATIONS_PASS_MS);
		expect(usage.tenantIdsUsingConsole).toHaveBeenCalledTimes(2);

		await pass.onModuleDestroy();
		await jest.advanceTimersByTimeAsync(ADMIN_INVITATIONS_PASS_MS);
		expect(usage.tenantIdsUsingConsole).toHaveBeenCalledTimes(2);
	});

	describe('under DB_ORM=mikro-orm', () => {
		const originalOrm = process.env.DB_ORM;
		let mikroOrm: IMikroOrmOutsideRequest;

		beforeEach(async () => {
			mikroOrm = await mikroOrmOutsideRequest();
			process.env.DB_ORM = 'mikro-orm';
		});

		afterEach(async () => {
			if (originalOrm === undefined) {
				delete process.env.DB_ORM;
			} else {
				process.env.DB_ORM = originalOrm;
			}
			await mikroOrm.close();
		});

		it('runs each pass in a MikroORM request context of its own', async () => {
			jest.useFakeTimers();
			const { pass, usage } = build({}, mikroOrm.orm);
			usage.tenantIdsUsingConsole.mockImplementation(async () => {
				await mikroOrm.write();
				return [];
			});

			pass.onApplicationBootstrap();
			await jest.advanceTimersByTimeAsync(ADMIN_INVITATIONS_FIRST_PASS_MS);
			await pass.onModuleDestroy();

			expect(await mikroOrm.rows()).toBe(1);
		});
	});
});
