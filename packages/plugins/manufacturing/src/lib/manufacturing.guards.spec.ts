/**
 * What a manufacturing route answers while `FEATURE_MANUFACTURING` is off and on: the decorator every controller of
 * the plugin carries, read by the platform's own feature guard. Only the feature service behind it is a stand-in, which
 * answers from a set of enabled codes.
 */
import { Controller, Get, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Cache } from 'cache-manager';
import { FeatureFlagGuard, FeatureService, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { ManufacturingGuarded } from './manufacturing.guards';

@Controller('manufacturing/probes')
@ManufacturingGuarded()
class ProbeController {
	@Get()
	list(): string[] {
		return [];
	}
}

/** The platform guard over a feature service that has the given codes on, and a cache that keeps nothing. */
function guardWith(enabled: readonly string[]): FeatureFlagGuard {
	const cache = { get: async () => undefined, set: async () => undefined } as unknown as Cache;
	const features = { isFeatureEnabled: async (code: string) => enabled.includes(code) } as unknown as FeatureService;
	return new FeatureFlagGuard(cache, new Reflector(), features);
}

function requestToProbe(): ExecutionContextHost {
	const request = { method: 'GET', url: '/api/manufacturing/probes' };
	return new ExecutionContextHost([request], ProbeController, ProbeController.prototype.list);
}

describe('ManufacturingGuarded', () => {
	it('answers 404 on a route while the feature is off, whatever else is on', async () => {
		const answer = guardWith(['FEATURE_CATALOG']).canActivate(requestToProbe());

		await expect(answer).rejects.toThrow(new NotFoundException('Cannot GET /api/manufacturing/probes'));
	});

	it('lets a request through while the feature is on', async () => {
		await expect(guardWith(['FEATURE_MANUFACTURING']).canActivate(requestToProbe())).resolves.toBe(true);
	});

	it('checks the tenant and the permission before the feature', () => {
		expect(Reflect.getMetadata(GUARDS_METADATA, ProbeController)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});
});
