import './testing/both-orms';

// The core barrel boots the whole application graph; the service gets the parts of it it uses.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/performance-core-stand-in').serviceCore());

import 'reflect-metadata';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { assertCurrentUserBelongsToOrganization, FeatureService } from '@gauzy/core';
import { ACME } from './testing/performance-database';
import { ACME_SCOPE, asCaller } from './testing/performance-services';
import { PerformanceScopeService } from './performance-scope.service';

const SISTER = ACME.sisterOrganizationId;

describe('PerformanceScopeService', () => {
	const belongs = jest.mocked(assertCurrentUserBelongsToOrganization);
	const isFeatureEnabledIn = jest.fn();
	const manager = {};
	const scopes = new PerformanceScopeService(
		{ manager } as DataSource,
		{ isFeatureEnabledIn } as unknown as FeatureService
	);

	beforeEach(() => {
		belongs.mockReset().mockResolvedValue(undefined);
		isFeatureEnabledIn.mockReset().mockResolvedValue(true);
	});

	it.each([[undefined], [null], [ACME.organizationId]])(
		'answers the organization of the session for %s, which the guards of the route checked',
		async (named) => {
			expect(await asCaller({}, () => scopes.resolve(named))).toEqual(ACME_SCOPE);
			expect(belongs).not.toHaveBeenCalled();
			expect(isFeatureEnabledIn).not.toHaveBeenCalled();
		}
	);

	it('answers another organization the caller may reach, once the feature is on for it', async () => {
		const scope = { tenantId: ACME.tenantId, organizationId: SISTER };

		expect(await asCaller({}, () => scopes.resolve(SISTER))).toEqual(scope);
		expect(belongs).toHaveBeenCalledWith(manager, SISTER);
		expect(isFeatureEnabledIn).toHaveBeenCalledWith('FEATURE_PERFORMANCE_REVIEWS', scope);
	});

	it('refuses an organization the caller may not reach, before it says anything about the feature', async () => {
		belongs.mockRejectedValue(new ForbiddenException());

		await expect(asCaller({}, () => scopes.resolve(SISTER))).rejects.toThrow(ForbiddenException);
		expect(isFeatureEnabledIn).not.toHaveBeenCalled();
	});

	it('answers 404 for an organization that has the feature off', async () => {
		isFeatureEnabledIn.mockResolvedValue(false);

		await expect(asCaller({}, () => scopes.resolve(SISTER))).rejects.toThrow(NotFoundException);
	});

	it('asks for the organization when neither the request nor the session names one', async () => {
		await expect(asCaller({ organizationId: null }, () => scopes.resolve())).rejects.toThrow(BadRequestException);
	});
});
