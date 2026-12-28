import { ConflictException, Injectable } from '@nestjs/common';
import {
	ID,
	IPerformanceScope,
	IPerformanceSetupRemoval,
	IPerformanceSetupUse,
	IRatingScale,
	IRatingScaleCreateInput,
	IRatingScaleUpdateInput,
	PerformanceErrorCode,
	PerformanceSetupUseEnum
} from '@gauzy/contracts';
import { ReviewTemplateService } from '../templates/review-template.service';
import { PerformanceSetupRecordService, statedIn, usesFound } from './performance-setup-record.service';
import { RatingScale } from './rating-scale.entity';
import { hasSamePoints, nearestPointBands, orderedBands, orderedPoints } from './rating-scale.rules';
import { MikroOrmRatingScaleRepository } from './repository/mikro-orm-rating-scale.repository';
import { TypeOrmRatingScaleRepository } from './repository/type-orm-rating-scale.repository';

/**
 * Maintains the rating scales of an organization. One of them is the default: the first one, until another takes its
 * place.
 */
@Injectable()
export class RatingScaleService extends PerformanceSetupRecordService<RatingScale> {
	constructor(
		readonly typeOrmRatingScaleRepository: TypeOrmRatingScaleRepository,
		readonly mikroOrmRatingScaleRepository: MikroOrmRatingScaleRepository,
		private readonly templates: ReviewTemplateService
	) {
		super(typeOrmRatingScaleRepository, mikroOrmRatingScaleRepository);
	}

	/**
	 * @throws ConflictException when another scale has the name, or an inactive scale would become the default.
	 * @throws BadRequestException when the points or the bands do not make a scale.
	 */
	async createScale(input: IRatingScaleCreateInput, scope: IPerformanceScope): Promise<RatingScale> {
		const { name, isActive = true } = input;
		const points = orderedPoints(input.points);
		const bands = input.bands ? orderedBands(input.bands, points) : nearestPointBands(points);
		const isFirst = (await this.findDefault(scope)) === null;
		const isDefault = isFirst || input.isDefault === true;
		assertActiveDefault({ isDefault, isActive });
		const { organizationId } = scope;
		const row = { name, points, bands, isDefault, isActive, organizationId };
		return this.writeNamed(name, scope, () =>
			isDefault ? this.replaceDefault(scope, (scales) => scales.create(row)) : this.create(row)
		);
	}

	/**
	 * New points without bands keep the bands while their values stay the same, and get the nearest scores otherwise.
	 *
	 * @throws NotFoundException when the organization has no such scale.
	 * @throws ConflictException when another scale has the name, the default would be unset or deactivated, or an
	 * inactive scale would become the default.
	 * @throws BadRequestException when the points or the bands do not make a scale.
	 */
	async updateScale(id: ID, input: IRatingScaleUpdateInput, scope: IPerformanceScope): Promise<RatingScale> {
		const scale = await this.get(id, scope);
		const { name, isDefault, isActive } = { ...scale, ...statedIn(input) };
		const staysDefault = isDefault && isActive;
		if (scale.isDefault && !staysDefault) {
			throw defaultRequired();
		}
		assertActiveDefault({ isDefault, isActive });
		const changes = { name, isDefault, isActive, ...changedPoints(scale, input) };
		const becomesDefault = isDefault && !scale.isDefault;
		await this.writeNamed(
			name,
			scope,
			() =>
				becomesDefault
					? this.replaceDefault(scope, (scales) => scales.update(id, changes))
					: this.update(id, changes),
			id
		);
		return this.get(id, scope);
	}

	/**
	 * Deletes a scale, or deactivates it when a template uses it.
	 *
	 * @throws ConflictException for the default scale, used or not: another one has to become the default first.
	 */
	override async remove(id: ID, scope: IPerformanceScope): Promise<IPerformanceSetupRemoval> {
		const scale = await this.get(id, scope);
		if (scale.isDefault) {
			throw defaultRequired();
		}
		return super.remove(id, scope);
	}

	/** The scale new templates of the organization start with, or null before it has any. */
	async findDefault({ organizationId }: IPerformanceScope): Promise<RatingScale | null> {
		const [scale] = await this.find({ where: { organizationId, isDefault: true } });
		return scale ?? null;
	}

	protected async usesOf(id: ID, scope: IPerformanceScope): Promise<IPerformanceSetupUse[]> {
		const count = await this.templates.countWithScale(id, scope);
		return usesFound([{ kind: PerformanceSetupUseEnum.REVIEW_TEMPLATE, count }]);
	}

	/**
	 * Unsets the default and writes the new one in one transaction, so an organization never has none or two.
	 *
	 * @param scope The organization.
	 * @param write Writes the new default.
	 */
	private async replaceDefault<R>(
		scope: IPerformanceScope,
		write: (scales: RatingScaleService) => Promise<R>
	): Promise<R> {
		const replace = () =>
			this.inTransaction(async (join) => {
				const scales = join(this as RatingScaleService);
				const current = await scales.findDefault(scope);
				if (current) {
					await scales.update(current.id, { isDefault: false });
				}
				return write(scales);
			});
		const before = await this.findDefault(scope);
		try {
			return await replace();
		} catch (error) {
			const now = await this.findDefault(scope);
			if (now?.id === before?.id) {
				throw error;
			}
			// Another request replaced the default at the same time and the unique index refused this one: it goes last.
			return replace();
		}
	}
}

function assertActiveDefault({ isDefault, isActive }: Pick<IRatingScale, 'isDefault' | 'isActive'>): void {
	if (isDefault && !isActive) {
		throw new ConflictException({
			message: 'The default scale is active',
			code: PerformanceErrorCode.DEFAULT_SCALE_INACTIVE
		});
	}
}

function defaultRequired(): ConflictException {
	return new ConflictException({
		message: 'Make another scale the default first',
		code: PerformanceErrorCode.DEFAULT_SCALE_REQUIRED
	});
}

/** The points and bands an update leaves the scale with; nothing when it is about neither. */
function changedPoints(
	scale: IRatingScale,
	input: IRatingScaleUpdateInput
): Partial<Pick<IRatingScale, 'points' | 'bands'>> {
	if (!input.points && !input.bands) {
		return {};
	}
	const points = input.points ? orderedPoints(input.points) : scale.points;
	if (input.bands) {
		return { points, bands: orderedBands(input.bands, points) };
	}
	const bands = hasSamePoints(points, scale.points) ? scale.bands : nearestPointBands(points);
	return { points, bands };
}
