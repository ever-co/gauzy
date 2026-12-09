import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
	ArrayMaxSize,
	ArrayNotEmpty,
	ArrayUnique,
	IsArray,
	IsDate,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min
} from 'class-validator';
import { DeadLetterStatus, ID } from '@gauzy/contracts';
import { JOB_DEAD_LETTER_REASON_MAX_LENGTH, JobDeadLetterService } from '@gauzy/core';
import { IAdminDeadLettersFilter } from '../admin-dead-letters.types';

/** The most letters one replay or discard acts on. */
export const DEAD_LETTER_SELECTION_MAX = 100;

/** The longest queue or job name the store holds. */
const NAME_MAX_LENGTH = 128;

/** `GET /admin/dead-letters`: a page of the dead letters, newest failure first. */
export class AdminDeadLettersQueryDTO implements IAdminDeadLettersFilter {
	@ApiPropertyOptional({ type: () => String, maxLength: NAME_MAX_LENGTH })
	@IsOptional()
	@IsString()
	@MaxLength(NAME_MAX_LENGTH)
	queueName?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: NAME_MAX_LENGTH })
	@IsOptional()
	@IsString()
	@MaxLength(NAME_MAX_LENGTH)
	jobName?: string;

	@ApiPropertyOptional({ type: () => String, enum: DeadLetterStatus })
	@IsOptional()
	@IsEnum(DeadLetterStatus)
	status?: DeadLetterStatus;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@Type(() => Date)
	@IsDate()
	failedAfter?: Date;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@Type(() => Date)
	@IsDate()
	failedBefore?: Date;

	@ApiPropertyOptional({ type: () => Number, minimum: 1, maximum: JobDeadLetterService.MAX_PAGE_SIZE })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(JobDeadLetterService.MAX_PAGE_SIZE)
	limit?: number;

	@ApiPropertyOptional({ type: () => Number, minimum: 0 })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(0)
	offset?: number;
}

/** `POST /admin/dead-letters/replay`: the letters to put back on their queues. */
export class AdminDeadLetterSelectionDTO {
	@ApiProperty({ type: () => [String], minItems: 1, maxItems: DEAD_LETTER_SELECTION_MAX })
	@IsArray()
	@ArrayNotEmpty()
	@ArrayMaxSize(DEAD_LETTER_SELECTION_MAX)
	@ArrayUnique()
	@IsUUID('all', { each: true })
	ids: ID[];
}

/** `POST /admin/dead-letters/discard`: the letters not worth retrying, and why. */
export class AdminDeadLetterDiscardDTO extends AdminDeadLetterSelectionDTO {
	@ApiProperty({ type: () => String, maxLength: JOB_DEAD_LETTER_REASON_MAX_LENGTH })
	@IsString()
	@IsNotEmpty()
	@MaxLength(JOB_DEAD_LETTER_REASON_MAX_LENGTH)
	reason: string;
}
