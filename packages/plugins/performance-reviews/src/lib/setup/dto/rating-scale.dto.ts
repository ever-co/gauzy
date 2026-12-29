import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
	ArrayMaxSize,
	ArrayMinSize,
	IsArray,
	IsBoolean,
	IsInt,
	IsNotEmpty,
	IsNumber,
	IsObject,
	IsOptional,
	IsString,
	Max,
	MaxLength,
	Min,
	ValidateIf,
	ValidateNested
} from 'class-validator';
import {
	IRatingScaleBand,
	IRatingScaleCreateInput,
	IRatingScalePoint,
	IRatingScaleUpdateInput,
	PERFORMANCE_LIMITS
} from '@gauzy/contracts';
import { CreatePerformanceSetupRecordDTO, isStated } from './performance-setup-record.dto';
import { trimmed, trimmedOrNull } from './performance-text.transforms';

export class RatingScalePointDTO implements IRatingScalePoint {
	@ApiProperty({
		type: () => Number,
		minimum: PERFORMANCE_LIMITS.minPointValue,
		maximum: PERFORMANCE_LIMITS.maxPointValue
	})
	@IsInt()
	@Min(PERFORMANCE_LIMITS.minPointValue)
	@Max(PERFORMANCE_LIMITS.maxPointValue)
	readonly value!: number;

	@ApiProperty({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxPointLabelLength })
	@Transform(trimmed)
	@IsString()
	@IsNotEmpty()
	@MaxLength(PERFORMANCE_LIMITS.maxPointLabelLength)
	readonly label!: string;

	@ApiPropertyOptional({
		type: () => String,
		maxLength: PERFORMANCE_LIMITS.maxPointDescriptionLength,
		nullable: true
	})
	@Transform(trimmedOrNull)
	@IsOptional()
	@IsString()
	@MaxLength(PERFORMANCE_LIMITS.maxPointDescriptionLength)
	readonly description?: string | null;
}

/** The scores from `min`, included, to `max` propose `point`; a score equal to `max` belongs to the next band. */
export class RatingScaleBandDTO implements IRatingScaleBand {
	@ApiProperty({ type: () => Number })
	@IsNumber({ maxDecimalPlaces: PERFORMANCE_LIMITS.scoreDecimals })
	@Min(PERFORMANCE_LIMITS.minPointValue)
	@Max(PERFORMANCE_LIMITS.maxPointValue)
	readonly min!: number;

	@ApiProperty({ type: () => Number })
	@IsNumber({ maxDecimalPlaces: PERFORMANCE_LIMITS.scoreDecimals })
	@Min(PERFORMANCE_LIMITS.minPointValue)
	@Max(PERFORMANCE_LIMITS.maxPointValue)
	readonly max!: number;

	/** The value of the scale point. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	readonly point!: number;
}

export class CreateRatingScaleDTO extends CreatePerformanceSetupRecordDTO implements IRatingScaleCreateInput {
	@ApiProperty({
		type: () => [RatingScalePointDTO],
		minItems: PERFORMANCE_LIMITS.minScalePoints,
		maxItems: PERFORMANCE_LIMITS.maxScalePoints
	})
	@IsArray()
	@ArrayMinSize(PERFORMANCE_LIMITS.minScalePoints)
	@ArrayMaxSize(PERFORMANCE_LIMITS.maxScalePoints)
	@IsObject({ each: true })
	@ValidateNested({ each: true })
	@Type(() => RatingScalePointDTO)
	readonly points!: RatingScalePointDTO[];

	/** One band per point. Left out, each point gets the scores nearest to it. */
	@ApiPropertyOptional({ type: () => [RatingScaleBandDTO] })
	@ValidateIf(isStated)
	@IsArray()
	@ArrayMaxSize(PERFORMANCE_LIMITS.maxScalePoints)
	@IsObject({ each: true })
	@ValidateNested({ each: true })
	@Type(() => RatingScaleBandDTO)
	readonly bands?: RatingScaleBandDTO[];

	/** Takes the place of the current default. The first scale of an organization is its default either way. */
	@ApiPropertyOptional({ type: () => Boolean })
	@ValidateIf(isStated)
	@IsBoolean()
	readonly isDefault?: boolean;
}

/** A member that is left out stays as it is; one stated as null is refused. */
export class UpdateRatingScaleDTO
	extends PartialType(CreateRatingScaleDTO, { skipNullProperties: false })
	implements IRatingScaleUpdateInput {}
