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
import { ADMIN_INVITE_FOLLOW_UP_ENV } from './admin-invitations-switch';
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
	const followUp = process.env[ADMIN_INVITE_FOLLOW_UP_ENV];

	beforeEach(() => {
		for (const level of ['log', 'warn', 'debug'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
		}
		process.env[ADMIN_INVITE_FOLLOW_UP_ENV] = 'true';
	});

	afterEach(() => {
		if (followUp === undefined) {
			delete process.env[ADMIN_INVITE_FOLLOW_UP_ENV];
		} else {
			process.env[ADMIN_INVITE_FOLLOW_UP_ENV] = followUp;
		}
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	describe('while the deployment has not switched the follow-up on', () => {
		it.each([
			['unset', undefined],
			['empty', ''],
			['false', 'false'],
			['not understood', 'yes']
		])('reminds and expires nothing, %s, even for a tenant using the console', async (_name, value) => {
			if (value === undefined) {
				delete process.env[ADMIN_INVITE_FOLLOW_UP_ENV];
			} else {
				process.env[ADMIN_INVITE_FOLLOW_UP_ENV] = value;
			}
			const { pass, usage, invitations } = build({ tenants: ['tenant-acme'] });

			await pass.followUp(NOW);

			expect(usage.tenantIdsUsingConsole).not.toHaveBeenCalled();
			expect(invitations.expireLapsed).not.toHaveBeenCalled();
			expect(invitations.remindAtHalfLife).not.toHaveBeenCalled();
		});

		it('starts no pass at boot', async () => {
			delete process.env[ADMIN_INVITE_FOLLOW_UP_ENV];
			jest.useFakeTimers();
			const { pass, usage } = build({ tenants: ['tenant-acme'] });

			pass.onApplicationBootstrap();
			await jest.advanceTimersByTimeAsync(ADMIN_INVITATIONS_FIRST_PASS_MS + ADMIN_INVITATIONS_PASS_MS);
			await pass.onModuleDestroy();

			expect(usage.tenantIdsUsingConsole).not.toHaveBeenCalled();
		});

		it('says once that a value it does not understand keeps it off, without the value', () => {
			process.env[ADMIN_INVITE_FOLLOW_UP_ENV] = 'planted-switch-value-7f3a';

			build();

			expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
			expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining(ADMIN_INVITE_FOLLOW_UP_ENV));
			expect(Logger.prototype.warn).not.toHaveBeenCalledWith(
				expect.stringContaining('planted-switch-value-7f3a')
			);
		});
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
