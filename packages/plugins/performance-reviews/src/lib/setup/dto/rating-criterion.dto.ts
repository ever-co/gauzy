import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
	ArrayMaxSize,
	IsArray,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsObject,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min,
	ValidateIf,
	ValidateNested
} from 'class-validator';
import {
	ID,
	IRatingCriterionCreateInput,
	IRatingCriterionExample,
	IRatingCriterionUpdateInput,
	PERFORMANCE_LIMITS,
	RatingCriterionKindEnum
} from '@gauzy/contracts';
import { CreateDescribedSetupRecordDTO, isStated } from './performance-setup-record.dto';
import { trimmed } from './performance-text.transforms';

export class RatingCriterionExampleDTO implements IRatingCriterionExample {
	/** The value of the scale point the example is for. */
	@ApiProperty({
		type: () => Number,
		minimum: PERFORMANCE_LIMITS.minPointValue,
		maximum: PERFORMANCE_LIMITS.maxPointValue
	})
	@IsInt()
	@Min(PERFORMANCE_LIMITS.minPointValue)
	@Max(PERFORMANCE_LIMITS.maxPointValue)
	readonly point!: number;

	@ApiProperty({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxExampleLength })
	@Transform(trimmed)
	@IsString()
	@IsNotEmpty()
	@MaxLength(PERFORMANCE_LIMITS.maxExampleLength)
	readonly text!: string;
}

export class CreateRatingCriterionDTO extends CreateDescribedSetupRecordDTO implements IRatingCriterionCreateInput {
	@ApiPropertyOptional({ enum: RatingCriterionKindEnum, default: RatingCriterionKindEnum.GENERAL })
	@ValidateIf(isStated)
	@IsEnum(RatingCriterionKindEnum)
	readonly kind?: RatingCriterionKindEnum;

	/** The skill a competency rates; the other kinds have none. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid', nullable: true })
	@IsOptional()
	@IsUUID()
	readonly skillId?: ID | null;

	@ApiPropertyOptional({ type: () => [RatingCriterionExampleDTO], nullable: true })
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(PERFORMANCE_LIMITS.maxExamples)
	@IsObject({ each: true })
	@ValidateNested({ each: true })
	@Type(() => RatingCriterionExampleDTO)
	readonly examples?: RatingCriterionExampleDTO[] | null;
}

/** A member that is left out stays as it is; a name or a kind stated as null is refused. */
export class UpdateRatingCriterionDTO
	extends PartialType(CreateRatingCriterionDTO, { skipNullProperties: false })
	implements IRatingCriterionUpdateInput {}
