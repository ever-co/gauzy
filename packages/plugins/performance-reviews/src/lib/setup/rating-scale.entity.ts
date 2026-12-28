import { ApiProperty } from '@nestjs/swagger';
import { IRatingScale, IRatingScaleBand, IRatingScalePoint, PERFORMANCE_LIMITS } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	JsonColumn,
	LIVE_DEFAULT_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmRatingScaleRepository } from './repository/mikro-orm-rating-scale.repository';

/**
 * The points reviews are rated with, and the bands that turn a score into one of them (`rating_scale`). The live
 * unique index allows one default per organization whatever two requests do at the same time.
 */
@MultiORMEntity('rating_scale', { mikroOrmRepository: () => MikroOrmRatingScaleRepository })
@MultiORMPartialUniqueIndex(
	'UQ_rating_scale_default',
	['organizationId'],
	'"isDefault" = true AND "deletedAt" IS NULL',
	['organizationId', 'isDefaultKey']
)
@MultiORMPartialUniqueIndex('UQ_rating_scale_org_name', ['organizationId', 'name'], '"deletedAt" IS NULL', [
	'organizationId',
	'name',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY, LIVE_DEFAULT_KEY)
@ColumnIndex('IDX_rating_scale_org_default', ['organizationId', 'isDefault'])
export class RatingScale extends TenantOrganizationBaseEntity implements IRatingScale {
	@ApiProperty({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxNameLength })
	@MultiORMColumn({ type: 'varchar', length: PERFORMANCE_LIMITS.maxNameLength })
	name!: string;

	/** Lowest first. */
	@ApiProperty({ type: () => Object, isArray: true })
	@JsonColumn<IRatingScalePoint[]>()
	points!: IRatingScalePoint[];

	/** Lowest first, each starting where the one before ends. */
	@ApiProperty({ type: () => Object, isArray: true })
	@JsonColumn<IRatingScaleBand[]>()
	bands!: IRatingScaleBand[];

	@ApiProperty({ type: () => Boolean, default: false })
	@MultiORMColumn({ type: 'boolean', default: false })
	isDefault!: boolean;
}
