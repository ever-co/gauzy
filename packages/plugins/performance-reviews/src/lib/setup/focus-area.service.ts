import { Injectable } from '@nestjs/common';
import {
	ID,
	IFocusAreaCreateInput,
	IFocusAreaUpdateInput,
	IPerformanceScope,
	IPerformanceSetupUse,
	PerformanceSetupUseEnum
} from '@gauzy/contracts';
import { GoalPerformanceService } from '../goals/goal-performance.service';
import { ReviewTemplateService } from '../templates/review-template.service';
import { FocusArea } from './focus-area.entity';
import { PerformanceSetupRecordService, statedIn, usesFound } from './performance-setup-record.service';
import { MikroOrmFocusAreaRepository } from './repository/mikro-orm-focus-area.repository';
import { TypeOrmFocusAreaRepository } from './repository/type-orm-focus-area.repository';

/** Maintains the focus areas of an organization. */
@Injectable()
export class FocusAreaService extends PerformanceSetupRecordService<FocusArea> {
	constructor(
		readonly typeOrmFocusAreaRepository: TypeOrmFocusAreaRepository,
		readonly mikroOrmFocusAreaRepository: MikroOrmFocusAreaRepository,
		private readonly templates: ReviewTemplateService,
		private readonly goals: GoalPerformanceService
	) {
		super(typeOrmFocusAreaRepository, mikroOrmFocusAreaRepository);
	}

	/** @throws ConflictException when another focus area has the name. */
	async createFocusArea(input: IFocusAreaCreateInput, scope: IPerformanceScope): Promise<FocusArea> {
		const { name, description = null, isActive = true } = input;
		const { organizationId } = scope;
		return this.writeNamed(name, scope, () => this.create({ name, description, isActive, organizationId }));
	}

	/**
	 * @throws NotFoundException when the organization has no such focus area.
	 * @throws ConflictException when another focus area has the name.
	 */
	async updateFocusArea(id: ID, input: IFocusAreaUpdateInput, scope: IPerformanceScope): Promise<FocusArea> {
		const { name, description, isActive } = { ...(await this.get(id, scope)), ...statedIn(input) };
		await this.writeNamed(name, scope, () => this.update(id, { name, description, isActive }), id);
		return this.get(id, scope);
	}

	protected async usesOf(id: ID, scope: IPerformanceScope): Promise<IPerformanceSetupUse[]> {
		const templates = await this.templates.countWithFocusArea(id, scope);
		const goals = await this.goals.countInFocusArea(id, scope);
		return usesFound([
			{ kind: PerformanceSetupUseEnum.REVIEW_TEMPLATE, count: templates },
			{ kind: PerformanceSetupUseEnum.GOAL, count: goals }
		]);
	}
}
