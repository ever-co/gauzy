/**
 * Every console route answers 404 while `FEATURE_ADMIN_CONSOLE` is off for the tenant: each controller the console
 * module declares carries `FeatureFlagGuard` and the console code, and the kernel's guard refuses such a route while
 * the code is off.
 */
import { Controller, ExecutionContext, Get, Module, NotFoundException, Type, UseGuards } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { FeatureFlag, requiredFeatureFlags } from '@gauzy/common';
import { FeatureEnum } from '@gauzy/contracts';
import { AdminConsoleFeatures } from './admin-console.features';
import { AdminConsoleModule } from './admin-console.module';

type GuardModule = typeof import('@gauzy/core/src/lib/shared/guards/feature-flag.guard');

// The kernel's own guard spec enters the graph through the entities first: entering through the guard leaves it
// undefined where the entity graph reaches resolvers that apply it.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { FeatureFlagGuard } = jest.requireActual<GuardModule>('@gauzy/core/src/lib/shared/guards/feature-flag.guard');

interface IRoute {
	controller: string;
	handler: string;
}

type ModuleImport = Type | { module: Type };

function moduleOf(entry: ModuleImport): Type {
	if (typeof entry === 'function') {
		return entry;
	}
	return entry.module;
}

/**
 * The kernel's modules. A console module imports them for the providers its services and guards use; the routes
 * they declare are the kernel's own and answer as they always did.
 */
const KERNEL_MODULES = new Set<unknown>(Object.values(jest.requireActual<Record<string, unknown>>('@gauzy/core')));

/** The controllers a module declares, with those of the console modules it imports. */
function controllersOf(module: Type, seen = new Set<Type>()): Type[] {
	const isKernelModule = KERNEL_MODULES.has(module);
	if (seen.has(module) || isKernelModule) {
		return [];
	}
	seen.add(module);
	const own: Type[] = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module) ?? [];
	const imports: ModuleImport[] = Reflect.getMetadata(MODULE_METADATA.IMPORTS, module) ?? [];
	const imported = imports.map(moduleOf).flatMap((child) => controllersOf(child, seen));
	return [...own, ...imported];
}

/** The handlers of a controller that answer a route. */
function routeHandlersOf(controller: Type): string[] {
	const prototype = controller.prototype;
	const names = Object.getOwnPropertyNames(prototype);
	return names.filter((name) => Reflect.getMetadata(METHOD_METADATA, prototype[name]) !== undefined);
}

function httpContext(controller: Type, handler: string): ExecutionContext {
	return {
		getClass: () => controller,
		getHandler: () => controller.prototype[handler],
		getType: () => 'http',
		switchToHttp: () => ({ getRequest: () => ({ method: 'GET', url: `/api/admin/${handler}` }) })
	} as unknown as ExecutionContext;
}

function guardsOf(controller: Type, handler: string): Array<{ name?: string }> {
	const onClass = Reflect.getMetadata(GUARDS_METADATA, controller) ?? [];
	const onHandler = Reflect.getMetadata(GUARDS_METADATA, controller.prototype[handler]) ?? [];
	return [...onClass, ...onHandler];
}

function isGatedByConsole(controller: Type, handler: string): boolean {
	const hasFeatureGuard = guardsOf(controller, handler).some((guard) => guard?.name === 'FeatureFlagGuard');
	const flags = requiredFeatureFlags(new Reflector(), httpContext(controller, handler));
	const requiresConsole = flags.includes(AdminConsoleFeatures.ADMIN_CONSOLE);
	return hasFeatureGuard && requiresConsole;
}

/** Every route of a module that a tenant with the console off could still reach. */
function ungatedRoutes(module: Type): IRoute[] {
	const routes = controllersOf(module).flatMap((controller) =>
		routeHandlersOf(controller).map((handler) => ({ controller, handler }))
	);
	const ungated = routes.filter((route) => !isGatedByConsole(route.controller, route.handler));
	return ungated.map((route) => ({ controller: route.controller.name, handler: route.handler }));
}

@UseGuards(FeatureFlagGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Controller('/admin')
class GatedFixtureController {
	@Get('overview')
	overview() {
		return { cards: [] };
	}
}

@Controller('/admin')
class UngatedFixtureController {
	@Get('jobs')
	jobs() {
		return [];
	}
}

@UseGuards(FeatureFlagGuard)
@FeatureFlag(FeatureEnum.FEATURE_INVOICE)
@Controller('/admin')
class OtherFeatureFixtureController {
	@Get('errors')
	errors() {
		return [];
	}
}

@Module({ controllers: [UngatedFixtureController, OtherFeatureFixtureController] })
class FixtureChildModule {}

@Module({ controllers: [GatedFixtureController], imports: [FixtureChildModule] })
class FixtureModule {}

/** The kernel's guard over a cache and a feature service that answer `enabled` for the console code. */
function guard(enabled: boolean) {
	const entries = new Map<string, boolean>();
	const cache = {
		get: async (key: string) => entries.get(key),
		set: async (key: string, value: boolean) => {
			entries.set(key, value);
		},
		del: async (key: string) => entries.delete(key)
	};
	const features = { isFeatureEnabled: jest.fn(async () => enabled) };
	return { guard: new FeatureFlagGuard(cache as never, new Reflector(), features as never), features };
}

describe('console routes with FEATURE_ADMIN_CONSOLE off', () => {
	it('declares no route that the console feature does not gate', () => {
		expect(ungatedRoutes(AdminConsoleModule)).toEqual([]);
	});

	it("checks the console's own controllers, and none of the kernel modules it imports", () => {
		expect(controllersOf(AdminConsoleModule).map((controller) => controller.name)).toEqual([
			'AdminJobsController',
			'AdminDeadLettersController',
			'AdminWorkersController',
			'AdminPluginsController',
			'SettingsHubController',
			'DeploymentSwitchesController',
			'InstallationSettingsController',
			'AdminMembersController'
		]);
	});

	it('finds a route left without the guard or gated by another feature, in an imported module too', () => {
		expect(ungatedRoutes(FixtureModule)).toEqual([
			{ controller: 'UngatedFixtureController', handler: 'jobs' },
			{ controller: 'OtherFeatureFixtureController', handler: 'errors' }
		]);
	});

	it('answers a gated route 404 while the feature is off', async () => {
		const { guard: refusing, features } = guard(false);

		await expect(refusing.canActivate(httpContext(GatedFixtureController, 'overview'))).rejects.toBeInstanceOf(
			NotFoundException
		);
		expect(features.isFeatureEnabled).toHaveBeenCalledWith('FEATURE_ADMIN_CONSOLE');
	});

	it('lets the same route through once the feature is on', async () => {
		const { guard: allowing } = guard(true);

		await expect(allowing.canActivate(httpContext(GatedFixtureController, 'overview'))).resolves.toBe(true);
	});
});
