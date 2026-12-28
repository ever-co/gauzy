import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';
import { ID, PERFORMANCE_LIMITS } from '@gauzy/contracts';
import { trimmed, trimmedOrNull } from './performance-text.transforms';

/** Skips a member that is left out; one stated as null is checked, and refused, like any other value. */
export const isStated = (_input: object, value: unknown): boolean => value !== undefined;

/** What focus areas, criteria and scales are all created with. */
export class CreatePerformanceSetupRecordDTO {
	@ApiPropertyOptional({
		type: () => String,
		format: 'uuid',
		description: "The caller's current organization when left out"
	})
	@IsOptional()
	@IsUUID()
	readonly organizationId?: ID;

	@ApiProperty({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxNameLength })
	@Transform(trimmed)
	@IsString()
	@IsNotEmpty()
	@MaxLength(PERFORMANCE_LIMITS.maxNameLength)
	readonly name!: string;

	/** An inactive record stays where it is used and is no longer offered. */
	@ApiPropertyOptional({ type: () => Boolean, default: true })
	@ValidateIf(isStated)
	@IsBoolean()
	readonly isActive?: boolean;
}

/** What focus areas and criteria are created with. */
export class CreateDescribedSetupRecordDTO extends CreatePerformanceSetupRecordDTO {
	@ApiPropertyOptional({ type: () => String, maxLength: PERFORMANCE_LIMITS.maxDescriptionLength, nullable: true })
	@Transform(trimmedOrNull)
	@IsOptional()
	@IsString()
	@MaxLength(PERFORMANCE_LIMITS.maxDescriptionLength)
	readonly description?: string | null;
}
