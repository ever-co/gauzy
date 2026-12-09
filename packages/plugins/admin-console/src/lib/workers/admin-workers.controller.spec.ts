/**
 * The guards and permission of the workers, queues and plugins routes, read from the decorators Nest applies, and
 * what each route asks the workers service.
 *
 * `@gauzy/core` is the kernel pieces the services use, the permissions decorator, the operator rule and stand-ins
 * for the guards: its barrel boots the whole application graph. `@gauzy/scheduler` is the one predicate the workers
 * service reads, which no case here calls.
 */
jest.mock('@gauzy/scheduler', () => ({ isSchedulerQueueRootEnabled: jest.fn(() => false) }));
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/global-setting-writer'),
	Permissions: jest.requireActual('@gauzy/core/src/lib/shared/decorators/permissions.decorator').Permissions,
	RequestContext: { currentUserId: jest.fn(), hasRole: jest.fn() },
	TenantPermissionGuard: class TenantPermissionGuard {},
	PermissionGuard: class PermissionGuard {},
	FeatureFlagGuard: class FeatureFlagGuard {},
	TenantSettingService: class TenantSettingService {}
}));

import { RequestMethod, Type } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { FEATURE_METADATA, PERMISSIONS_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsolePermissions } from '../admin-console.permissions';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { AdminPluginsController } from './admin-plugins.controller';
import { AdminWorkersController } from './admin-workers.controller';
import { AdminWorkersService } from './admin-workers.service';

interface IRoute {
	controller: Type;
	handler: string;
	path: string;
}

const ROUTES: IRoute[] = [
	{ controller: AdminWorkersController, handler: 'listWorkers', path: '/admin/workers' },
	{ controller: AdminWorkersController, handler: 'readQueues', path: '/admin/queues' },
	{ controller: AdminPluginsController, handler: 'list', path: '/admin/plugins' }
];

function handlerOf(route: IRoute) {
	return route.controller.prototype[route.handler];
}

function pathOf(route: IRoute): string {
	const prefix = Reflect.getMetadata(PATH_METADATA, route.controller);
	const own = Reflect.getMetadata(PATH_METADATA, handlerOf(route));
	return [prefix, own].filter((part) => part !== '/').join('/');
}

function workersService() {
	return {
		listWorkers: jest.fn(async () => []),
		readQueues: jest.fn(async () => ({})),
		listPlugins: jest.fn(async () => [])
	};
}

describe('workers, queues and plugins routes', () => {
	it.each(ROUTES)('answers GET $path, a read', (route) => {
		expect(pathOf(route)).toBe(route.path);
		expect(Reflect.getMetadata(METHOD_METADATA, handlerOf(route))).toBe(RequestMethod.GET);
	});

	it.each(ROUTES)(
		'guards $path with the tenant, the permission, the console feature and the operator, in that order',
		(route) => {
			expect(Reflect.getMetadata(GUARDS_METADATA, route.controller)).toEqual([
				TenantPermissionGuard,
				PermissionGuard,
				FeatureFlagGuard,
				InstallationOperatorGuard
			]);
			expect(Reflect.getMetadata(GUARDS_METADATA, handlerOf(route))).toBeUndefined();
			expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, route.controller))).toEqual([
				AdminConsoleFeatures.ADMIN_CONSOLE
			]);
		}
	);

	it.each(ROUTES)('lets $path through with ADMIN_JOBS_VIEW, the key the jobs monitor reads', (route) => {
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, handlerOf(route))).toBeUndefined();
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, route.controller)).toEqual([
			AdminConsolePermissions.ADMIN_JOBS_VIEW
		]);
	});

	it('asks the service for the workers, the queues and the plugins at the instant of the request', async () => {
		const service = workersService();
		const workers = new AdminWorkersController(service as unknown as AdminWorkersService);
		const plugins = new AdminPluginsController(service as unknown as AdminWorkersService);

		await workers.listWorkers();
		await workers.readQueues();
		await plugins.list();

		expect(service.listWorkers).toHaveBeenCalledWith();
		expect(service.readQueues).toHaveBeenCalledWith();
		expect(service.listPlugins).toHaveBeenCalledWith();
	});
});
