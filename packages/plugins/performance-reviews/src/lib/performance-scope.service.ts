import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ID, IPerformanceScope } from '@gauzy/contracts';
import { assertCurrentUserBelongsToOrganization, FeatureService, RequestContext } from '@gauzy/core';
import { PerformanceReviewsFeatures } from './performance-reviews.features';

/** Tells which organization a request is about. */
@Injectable()
export class PerformanceScopeService {
	constructor(
		@InjectDataSource() private readonly dataSource: DataSource,
		private readonly featureService: FeatureService
	) {}

	/**
	 * The organization a request names, or the caller's current one.
	 *
	 * The route's feature guard answers for the current organization. One the request names besides is checked here: an
	 * administrator reaches any organization of the tenant, everyone else only their own, and the feature must be on
	 * for it as well.
	 *
	 * @param organizationId The organization the request names, if any.
	 * @returns The tenant and the organization.
	 * @throws BadRequestException when neither the request nor the caller's session names an organization.
	 * @throws ForbiddenException when the caller may not reach the organization.
	 * @throws NotFoundException when the feature is off for the organization.
	 */
	async resolve(organizationId?: ID | null): Promise<IPerformanceScope> {
		const tenantId = RequestContext.currentTenantId();
		const current = RequestContext.currentOrganizationId();
		const requested = organizationId || current;
		if (!tenantId || !requested) {
			throw new BadRequestException('Name the organization this request is about');
		}
		const scope: IPerformanceScope = { tenantId, organizationId: requested };
		if (requested !== current) {
			await assertCurrentUserBelongsToOrganization(this.dataSource.manager, requested);
			await this.assertFeatureOn(scope);
		}
		return scope;
	}

	private async assertFeatureOn(scope: IPerformanceScope): Promise<void> {
		const feature = PerformanceReviewsFeatures.PERFORMANCE_REVIEWS;
		const isEnabled = await this.featureService.isFeatureEnabledIn(feature, scope);
		if (!isEnabled) {
			throw new NotFoundException();
		}
	}
}
