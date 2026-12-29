import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { IsNull } from 'typeorm';
import {
	ID,
	IPerformanceScope,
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

/** The columns a change to a scale writes. */
type ScaleChanges = Partial<Pick<IRatingScale, 'name' | 'points' | 'bands' | 'isDefault' | 'isActive'>>;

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
	 * Only the members the change states are written, points and bands together: a scale another request makes the
	 * default at the same time stays the default.
	 *
	 * @throws NotFoundException when the organization has no such scale.
	 * @throws ConflictException when another scale has the name, the default would be unset or deactivated, or an
	 * inactive scale would become the default.
	 * @throws BadRequestException when the points or the bands do not make a scale.
	 */
	async updateScale(id: ID, input: IRatingScaleUpdateInput, scope: IPerformanceScope): Promise<RatingScale> {
		const scale = await this.get(id, scope);
		const { isDefault, isActive } = { ...scale, ...statedIn(input) };
		const staysDefault = isDefault && isActive;
		if (scale.isDefault && !staysDefault) {
			throw defaultRequired();
		}
		assertActiveDefault({ isDefault, isActive });
		const stated = statedIn({ name: input.name, isDefault: input.isDefault, isActive: input.isActive });
		const changes = { ...stated, ...changedPoints(scale, input) };
		await this.writeNamed(input.name, scope, () => this.writeChanges(id, changes, scope), id);
		return this.get(id, scope);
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

	/** @throws ConflictException for the default scale: another one has to become the default first. */
	protected override async deactivate(id: ID): Promise<void> {
		await this.writeUnlessDefault(id, { isActive: false });
	}

	/** @throws ConflictException for the default scale: another one has to become the default first. */
	protected override async withdraw(id: ID): Promise<void> {
		await this.inTransaction(async (join) => {
			const scales = join(this as RatingScaleService);
			// Changes nothing, but holds the row: no request makes the scale the default before it is deleted.
			await scales.writeUnlessDefault(id, { isDefault: false });
			await scales.softDelete(id);
		});
	}

	/** Writes a change to a scale, each kind of change with the condition that keeps the organization one default. */
	private async writeChanges(id: ID, changes: ScaleChanges, scope: IPerformanceScope): Promise<void> {
		if (changes.isDefault === true) {
			await this.replaceDefault(scope, (scales) => scales.writeDefault(id, changes));
			return;
		}
		if (changes.isDefault === false || changes.isActive === false) {
			await this.writeUnlessDefault(id, changes);
			return;
		}
		await this.update(id, changes);
	}

	/**
	 * Writes a scale as the default, active whatever another request made of it.
	 *
	 * @throws NotFoundException when another request deleted the scale; the current default then stays.
	 */
	private async writeDefault(id: ID, changes: ScaleChanges): Promise<void> {
		const isWritten = await this.updateWhile(id, { deletedAt: IsNull() }, { ...changes, isActive: true });
		if (!isWritten) {
			throw new NotFoundException('The rating scale was deleted');
		}
	}

	/**
	 * Writes a change the default scale may not get. A scale another request made the default after this one read it
	 * is refused as well.
	 *
	 * @throws NotFoundException when the organization has no such scale any more.
	 * @throws ConflictException when the scale is the default.
	 */
	private async writeUnlessDefault(id: ID, changes: ScaleChanges): Promise<void> {
		const isWritten = await this.updateWhile(id, { isDefault: false }, changes);
		if (!isWritten) {
			await this.findOneByIdString(id);
			throw defaultRequired();
		}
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
