/**
 * The guards and permissions of every jobs route, read from the decorators Nest applies, and what each route hands
 * the jobs service.
 *
 * `@gauzy/core` is the kernel pieces the job services use, the permissions and validation decorators, the operator
 * rule, a request context the cases set, and stand-ins for the guards: its barrel boots the whole application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/global-setting-writer'),
	Permissions: jest.requireActual('@gauzy/core/src/lib/shared/decorators/permissions.decorator').Permissions,
	UseValidationPipe: jest.requireActual('@gauzy/core/src/lib/shared/pipes/use-validation.pipe').UseValidationPipe,
	RequestContext: { currentUserId: jest.fn(() => '6f1c2a40-0000-4000-8000-000000000001'), hasRole: jest.fn() },
	TenantPermissionGuard: class TenantPermissionGuard {},
	PermissionGuard: class PermissionGuard {},
	FeatureFlagGuard: class FeatureFlagGuard {},
	TenantSettingService: class TenantSettingService {}
}));

import { HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { FEATURE_METADATA, PERMISSIONS_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsolePermissions } from '../admin-console.permissions';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { AdminJobsController } from './admin-jobs.controller';
import { AdminJobsService } from './admin-jobs.service';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const HANDLERS = ['list', 'detail', 'runs', 'control', 'run'] as const;
const READS = ['list', 'detail', 'runs'];
const WRITES = ['control', 'run'];

function handlerOf(name: (typeof HANDLERS)[number]) {
	return AdminJobsController.prototype[name];
}

/** The permissions a route requires: its own, or the controller's when it states none. */
function permissionsOf(name: (typeof HANDLERS)[number]): string[] {
	const own = Reflect.getMetadata(PERMISSIONS_METADATA, handlerOf(name));
	return own ?? Reflect.getMetadata(PERMISSIONS_METADATA, AdminJobsController);
}

function controllerOver() {
	const jobs = {
		listJobs: jest.fn(async () => []),
		findJob: jest.fn(async () => ({})),
		listRuns: jest.fn(async () => ({ items: [], total: 0 })),
		changeControl: jest.fn(async () => ({})),
		requestRun: jest.fn(async () => ({}))
	};
	return { controller: new AdminJobsController(jobs as unknown as AdminJobsService), jobs };
}

describe('AdminJobsController', () => {
	it('guards every route with the tenant, the permission, the console feature and the operator, in that order', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, AdminJobsController)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard,
			InstallationOperatorGuard
		]);
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, AdminJobsController))).toEqual([
			AdminConsoleFeatures.ADMIN_CONSOLE
		]);
		for (const name of HANDLERS) {
			expect({ name, guards: Reflect.getMetadata(GUARDS_METADATA, handlerOf(name)) }).toEqual({
				name,
				guards: undefined
			});
		}
	});

	it.each(READS)('lets %s through with ADMIN_JOBS_VIEW', (name) => {
		expect(permissionsOf(name as (typeof HANDLERS)[number])).toEqual([AdminConsolePermissions.ADMIN_JOBS_VIEW]);
	});

	it.each(WRITES)('requires ADMIN_JOBS_MANAGE for %s', (name) => {
		expect(permissionsOf(name as (typeof HANDLERS)[number])).toEqual([AdminConsolePermissions.ADMIN_JOBS_MANAGE]);
	});

	it('answers a run request 202, as accepted for a process to take', () => {
		expect(Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf('run'))).toBe(HttpStatus.ACCEPTED);
	});

	it('hands the service the trimmed job id, the filter, the change and the signed-in operator', async () => {
		const { controller, jobs } = controllerOver();
		const change = { paused: true, reason: 'Provider outage', version: 2 };

		await controller.detail(' outbox-dispatch ');
		await controller.runs('outbox-dispatch', { status: undefined, limit: 20 });
		await controller.control('outbox-dispatch', change);
		await controller.run('outbox-dispatch');

		expect(jobs.findJob).toHaveBeenCalledWith('outbox-dispatch');
		expect(jobs.listRuns).toHaveBeenCalledWith('outbox-dispatch', { status: undefined, limit: 20 });
		expect(jobs.changeControl).toHaveBeenCalledWith('outbox-dispatch', change, MARIE);
		expect(jobs.requestRun).toHaveBeenCalledWith('outbox-dispatch', MARIE);
	});

	it('refuses an empty job id before the service is called', () => {
		const { controller, jobs } = controllerOver();

		expect(() => controller.run('  ')).toThrow();
		expect(jobs.requestRun).not.toHaveBeenCalled();
	});
});
