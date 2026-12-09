/**
 * Every route of the plugin answers 404 while `FEATURE_ORGANIZATION_STRUCTURE` is off for the tenant: each controller
 * the plugin's module reaches carries `FeatureFlagGuard` and the plugin's code, and the kernel's guard refuses such a
 * route while the code is off.
 */
import 'reflect-metadata';
import { Controller, ExecutionContext, Get, Module, NotFoundException, Type, UseGuards } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { FeatureFlag, requiredFeatureFlags } from '@gauzy/common';
import { FeatureEnum } from '@gauzy/contracts';
import { OrganizationStructureFeatures } from './organization-structure.features';
import { OrganizationStructureModule } from './organization-structure.module';

type GuardModule = typeof import('@gauzy/core/src/lib/shared/guards/feature-flag.guard');

// The kernel's entity graph loads first, as the core guard specs do: entering it through the guard leaves the guard
// undefined where the graph reaches the resolvers that apply it.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { FeatureFlagGuard } = jest.requireActual<GuardModule>('@gauzy/core/src/lib/shared/guards/feature-flag.guard');

const FEATURE = OrganizationStructureFeatures.ORGANIZATION_STRUCTURE;

type ModuleEntry = Type | { module: Type };

/** The module an `imports` entry names, a dynamic module included. */
function moduleOf(entry: ModuleEntry): Type {
	if (typeof entry === 'function') {
		return entry;
	}
	return entry.module;
}

/** The controllers of a module and of every module it imports. */
function controllersOf(module: Type, visited = new Set<Type>()): Type[] {
	if (visited.has(module)) {
		return [];
	}
	visited.add(module);
	const own: Type[] = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module) ?? [];
	const imports: ModuleEntry[] = Reflect.getMetadata(MODULE_METADATA.IMPORTS, module) ?? [];
	const imported = imports.flatMap((entry) => controllersOf(moduleOf(entry), visited));
	return [...own, ...imported];
}

function routeHandlersOf(controller: Type): string[] {
	const names = Object.getOwnPropertyNames(controller.prototype);
	return names.filter((name) => Reflect.getMetadata(METHOD_METADATA, controller.prototype[name]) !== undefined);
}

function requestTo(controller: Type, handler: string): ExecutionContext {
	const request = { method: 'GET', url: `/api/organization-structure/${handler}` };
	return {
		getClass: () => controller,
		getHandler: () => controller.prototype[handler],
		getType: () => 'http',
		switchToHttp: () => ({ getRequest: () => request })
	} as unknown as ExecutionContext;
}

function hasFeatureGuard(controller: Type, handler: string): boolean {
	const onClass: Array<{ name?: string }> = Reflect.getMetadata(GUARDS_METADATA, controller) ?? [];
	const onHandler: Array<{ name?: string }> =
		Reflect.getMetadata(GUARDS_METADATA, controller.prototype[handler]) ?? [];
	return [...onClass, ...onHandler].some((guard) => guard?.name === 'FeatureFlagGuard');
}

function isGatedByFeature(controller: Type, handler: string): boolean {
	const guarded = hasFeatureGuard(controller, handler);
	const flags = requiredFeatureFlags(new Reflector(), requestTo(controller, handler));
	const requiresFeature = flags.includes(FEATURE);
	return guarded && requiresFeature;
}

/** The routes of a module that a tenant with the feature off could still reach, as `Controller.handler`. */
function ungatedRoutes(module: Type): string[] {
	const routes = controllersOf(module).flatMap((controller) =>
		routeHandlersOf(controller).map((handler) => ({ controller, handler }))
	);
	const ungated = routes.filter(({ controller, handler }) => !isGatedByFeature(controller, handler));
	return ungated.map(({ controller, handler }) => `${controller.name}.${handler}`);
}

@UseGuards(FeatureFlagGuard)
@FeatureFlag(FEATURE)
@Controller('/organization-structure')
class TreeFixtureController {
	@Get('tree')
	tree() {
		return { roots: [] };
	}
}

@Controller('/organization-structure')
class ProfileFixtureController {
	@Get('profile')
	profile() {
		return {};
	}
}

@UseGuards(FeatureFlagGuard)
@FeatureFlag(FeatureEnum.FEATURE_INVOICE)
@Controller('/organization-structure')
class OverviewFixtureController {
	@Get('overview')
	overview() {
		return {};
	}
}

@Module({ controllers: [ProfileFixtureController, OverviewFixtureController] })
class ImportedFixtureModule {}

@Module({ controllers: [TreeFixtureController], imports: [ImportedFixtureModule] })
class FixtureModule {}

/** The kernel's guard over a feature service that answers `enabled` for every code. */
function kernelGuard(enabled: boolean) {
	const cached = new Map<string, unknown>();
	const cache = {
		get: async (key: string) => cached.get(key),
		set: async (key: string, value: unknown) => {
			cached.set(key, value);
		},
		del: async (key: string) => cached.delete(key)
	};
	const features = { isFeatureEnabled: jest.fn(async () => enabled) };
	const guard = new FeatureFlagGuard(cache as never, new Reflector(), features as never);
	return { guard, features };
}

describe('organization structure routes with the feature off', () => {
	it('declares no route that FEATURE_ORGANIZATION_STRUCTURE does not gate', () => {
		expect(ungatedRoutes(OrganizationStructureModule)).toEqual([]);
	});

	it('finds a route left without the guard or gated by another code, in an imported module too', () => {
		expect(ungatedRoutes(FixtureModule)).toEqual([
			'ProfileFixtureController.profile',
			'OverviewFixtureController.overview'
		]);
	});

	it('answers a gated route 404 while the feature is off', async () => {
		const { guard, features } = kernelGuard(false);

		await expect(guard.canActivate(requestTo(TreeFixtureController, 'tree'))).rejects.toBeInstanceOf(
			NotFoundException
		);
		expect(features.isFeatureEnabled).toHaveBeenCalledWith('FEATURE_ORGANIZATION_STRUCTURE');
	});

	it('lets the same route through once the feature is on', async () => {
		const { guard } = kernelGuard(true);

		await expect(guard.canActivate(requestTo(TreeFixtureController, 'tree'))).resolves.toBe(true);
	});
});
