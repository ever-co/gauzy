import { BadRequestException, Injectable } from '@nestjs/common';
import {
	ID,
	IPerformanceScope,
	IPerformanceSetupUse,
	IRatingCriterionCreateInput,
	IRatingCriterionExample,
	IRatingCriterionUpdateInput,
	PerformanceErrorCode,
	PerformanceSetupUseEnum,
	RatingCriterionKindEnum
} from '@gauzy/contracts';
import { MultiORMEnum, Skill } from '@gauzy/core';
import { ReviewTemplateService } from '../templates/review-template.service';
import { PerformanceSetupRecordService, statedIn, usesFound } from './performance-setup-record.service';
import { RatingCriterion } from './rating-criterion.entity';
import { MikroOrmRatingCriterionRepository } from './repository/mikro-orm-rating-criterion.repository';
import { TypeOrmRatingCriterionRepository } from './repository/type-orm-rating-criterion.repository';

/** Maintains the rating criteria of an organization. */
@Injectable()
export class RatingCriterionService extends PerformanceSetupRecordService<RatingCriterion> {
	constructor(
		readonly typeOrmRatingCriterionRepository: TypeOrmRatingCriterionRepository,
		readonly mikroOrmRatingCriterionRepository: MikroOrmRatingCriterionRepository,
		private readonly templates: ReviewTemplateService
	) {
		super(typeOrmRatingCriterionRepository, mikroOrmRatingCriterionRepository);
	}

	/**
	 * @throws ConflictException when another criterion has the name.
	 * @throws BadRequestException when a competency names no skill of the organization, another kind names one, or
	 * two examples are for one point.
	 */
	async createCriterion(input: IRatingCriterionCreateInput, scope: IPerformanceScope): Promise<RatingCriterion> {
		const { name, description = null, kind = RatingCriterionKindEnum.GENERAL, isActive = true } = input;
		const examples = orderedExamples(input.examples);
		const skillId = await this.skillOf(kind, input.skillId, scope);
		const { organizationId } = scope;
		return this.writeNamed(name, scope, () =>
			this.create({ name, description, kind, examples, skillId, isActive, organizationId })
		);
	}

	/**
	 * A criterion that becomes a competency needs a skill, and one that stops being a competency loses its skill.
	 *
	 * @throws NotFoundException when the organization has no such criterion.
	 * @throws ConflictException when another criterion has the name.
	 * @throws BadRequestException as {@link createCriterion} does.
	 */
	async updateCriterion(
		id: ID,
		input: IRatingCriterionUpdateInput,
		scope: IPerformanceScope
	): Promise<RatingCriterion> {
		const criterion = await this.get(id, scope);
		const { name, description, kind, isActive } = { ...criterion, ...statedIn(input) };
		const examples = input.examples === undefined ? criterion.examples : orderedExamples(input.examples);
		const skillId = await this.changedSkillOf(criterion, input, scope);
		const changes = { name, description, kind, examples, skillId, isActive };
		await this.writeNamed(name, scope, () => this.update(id, changes as never), id);
		return this.get(id, scope);
	}

	protected async usesOf(id: ID, scope: IPerformanceScope): Promise<IPerformanceSetupUse[]> {
		const count = await this.templates.countWithCriterion(id, scope);
		return usesFound([{ kind: PerformanceSetupUseEnum.REVIEW_TEMPLATE, count }]);
	}

	/** A competency whose skill was deleted keeps being editable: its skill is asked for when the change is about it. */
	private async changedSkillOf(
		criterion: RatingCriterion,
		input: IRatingCriterionUpdateInput,
		scope: IPerformanceScope
	): Promise<ID | null> {
		const kind = input.kind ?? criterion.kind;
		const isUntouched = kind === criterion.kind && input.skillId === undefined;
		if (isUntouched) {
			return criterion.skillId ?? null;
		}
		const isCompetency = kind === RatingCriterionKindEnum.COMPETENCY;
		const kept = isCompetency ? criterion.skillId : null;
		return this.skillOf(kind, input.skillId === undefined ? kept : input.skillId, scope);
	}

	/** The skill a criterion of the kind may have. */
	private async skillOf(
		kind: RatingCriterionKindEnum,
		skillId: ID | null | undefined,
		scope: IPerformanceScope
	): Promise<ID | null> {
		if (kind !== RatingCriterionKindEnum.COMPETENCY) {
			if (skillId) {
				throw new BadRequestException({
					message: 'Only a competency rates a skill',
					code: PerformanceErrorCode.CRITERION_SKILL_UNEXPECTED
				});
			}
			return null;
		}
		const isKnown = Boolean(skillId) && (await this.hasSkill(skillId, scope));
		if (!isKnown) {
			throw new BadRequestException({
				message: 'A competency names a skill of the organization',
				code: PerformanceErrorCode.CRITERION_SKILL_REQUIRED
			});
		}
		return skillId;
	}

	/** Whether the skill is one of the organization's, or one of the tenant for every organization. */
	private async hasSkill(id: ID, { tenantId, organizationId }: IPerformanceScope): Promise<boolean> {
		const where = { id, tenantId };
		const skill =
			this.ormType === MultiORMEnum.MikroORM
				? await this.mikroOrmRepository.getEntityManager().findOne(Skill, where, { disableIdentityMap: true })
				: await this.typeOrmRepository.manager.findOneBy(Skill, where);
		return Boolean(skill) && (!skill.organizationId || skill.organizationId === organizationId);
	}
}

/** The examples by their point, lowest first. */
function orderedExamples(examples: IRatingCriterionExample[] | null | undefined): IRatingCriterionExample[] | null {
	if (!examples || examples.length === 0) {
		return null;
	}
	const points = new Set(examples.map((example) => example.point));
	if (points.size < examples.length) {
		throw new BadRequestException({
			message: 'A criterion has one example for a point',
			code: PerformanceErrorCode.CRITERION_EXAMPLES_INVALID
		});
	}
	return examples.map(({ point, text }) => ({ point, text })).sort((left, right) => left.point - right.point);
}
