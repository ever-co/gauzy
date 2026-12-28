import { Injectable, Logger } from '@nestjs/common';
import { ID, IPerformanceScope, IWeightedCriterion, IWeightedFocusArea } from '@gauzy/contracts';
import { ReviewTemplateService } from '../templates/review-template.service';
import { FocusAreaService } from './focus-area.service';
import { STARTER_CRITERIA, STARTER_FOCUS_AREAS, STARTER_SCALE, STARTER_TEMPLATE } from './performance-starter-setup';
import { RatingCriterionService } from './rating-criterion.service';
import { nearestPointBands, orderedPoints } from './rating-scale.rules';
import { RatingScaleService } from './rating-scale.service';

/**
 * Gives an organization its starter setup the first time it uses the feature: a five-point scale with bands, three
 * focus areas, six criteria and one template.
 *
 * Switching a feature on tells nobody, for a whole tenant or for one organization, so the first request to the setup
 * of an organization does it. An organization that has any setup record, a deleted one included, is left as it is:
 * switching the feature off and on again adds nothing. Goals and key results are neither read nor written.
 */
@Injectable()
export class PerformanceFirstEnableService {
	private readonly logger = new Logger(PerformanceFirstEnableService.name);

	/** The organizations known to have a setup, which spares every later request the look into four tables. */
	private readonly ready = new Set<ID>();

	/** The starts in progress: the requests a page sends at once wait for one start instead of racing for it. */
	private readonly starting = new Map<ID, Promise<void>>();

	constructor(
		private readonly focusAreas: FocusAreaService,
		private readonly criteria: RatingCriterionService,
		private readonly scales: RatingScaleService,
		private readonly templates: ReviewTemplateService
	) {}

	/**
	 * Makes sure the organization has a setup. A failure is logged and the request goes on without one: the next
	 * request tries again.
	 *
	 * @param scope The organization, which the caller may reach and which has the feature on.
	 */
	async ensureStarted(scope: IPerformanceScope): Promise<void> {
		const { organizationId } = scope;
		if (this.ready.has(organizationId)) {
			return;
		}
		const start = this.starting.get(organizationId) ?? this.start(scope);
		this.starting.set(organizationId, start);
		try {
			await start;
		} finally {
			this.starting.delete(organizationId);
		}
	}

	private async start(scope: IPerformanceScope): Promise<void> {
		try {
			const hasSetup = await this.hasSetup(scope);
			if (!hasSetup) {
				await this.addStarterSetup(scope);
			}
			this.ready.add(scope.organizationId);
		} catch (error) {
			// Another process may have started the same organization: the unique names then refused this start whole.
			if (await this.hasSetup(scope).catch(() => false)) {
				this.ready.add(scope.organizationId);
				return;
			}
			this.logger.error(`No starter setup for organization ${scope.organizationId}: ${String(error)}`);
		}
	}

	/** Whether the organization has, or ever had, a record of the setup. */
	private async hasSetup({ organizationId }: IPerformanceScope): Promise<boolean> {
		const options = { where: { organizationId }, withDeleted: true };
		for (const service of [this.focusAreas, this.criteria, this.scales, this.templates]) {
			const count = await service.count(options);
			if (count > 0) {
				return true;
			}
		}
		return false;
	}

	/** Adds the whole setup or, when anything fails, nothing of it. */
	private async addStarterSetup({ organizationId }: IPerformanceScope): Promise<void> {
		await this.focusAreas.inTransaction(async (join) => {
			const focusAreas: IWeightedFocusArea[] = [];
			for (const { weight, ...focusArea } of STARTER_FOCUS_AREAS) {
				const { id } = await join(this.focusAreas).create({ ...focusArea, organizationId });
				focusAreas.push({ focusAreaId: id, weight });
			}
			const criteria: IWeightedCriterion[] = [];
			for (const { weight, ...criterion } of STARTER_CRITERIA) {
				const { id } = await join(this.criteria).create({ ...criterion, organizationId });
				criteria.push({ criterionId: id, weight });
			}
			const points = orderedPoints(STARTER_SCALE.points);
			const scale = await join(this.scales).create({
				name: STARTER_SCALE.name,
				points,
				bands: nearestPointBands(points),
				isDefault: true,
				organizationId
			});
			await join(this.templates).create({
				...STARTER_TEMPLATE,
				scaleId: scale.id,
				focusAreas,
				selfCriteria: criteria,
				reviewerCriteria: criteria,
				organizationId
			});
		});
	}
}
