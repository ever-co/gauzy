import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
	IsEnum,
	IsInt,
	IsISO8601,
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min,
	ValidateIf
} from 'class-validator';
import {
	ID,
	IReminderCreateInput,
	IReminderListInput,
	IReminderUpdateInput,
	REMINDER_LIMITS,
	ReminderStatusEnum
} from '@gauzy/contracts';
import { TaskAutomationOrganizationDTO } from '../../dto/task-automation.dto';

const MAX_PAGE_SIZE = 100;

/** A date, a time and its zone: `Z`, or an offset such as `+02:00`. */
const STATES_ITS_ZONE = /^[\d-]{10}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})$/i;

/** A date and time with its zone: one without would be read in the server's, and the reminder come hours off. */
function IsMomentInTime(): PropertyDecorator {
	return applyDecorators(
		IsISO8601({ strict: true }),
		Matches(STATES_ITS_ZONE, { message: '$property states its time zone, for example 2027-01-04T09:00:00+02:00.' })
	);
}

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** `GET /reminders`: optionally only those of a status, or about a record. */
export class ReminderListQueryDTO extends TaskAutomationOrganizationDTO implements IReminderListInput {
	@ApiPropertyOptional({ enum: ReminderStatusEnum })
	@IsOptional()
	@IsEnum(ReminderStatusEnum)
	status?: ReminderStatusEnum;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	recordType?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	recordId?: ID;

	@ApiPropertyOptional({ type: () => Number, minimum: 1, maximum: MAX_PAGE_SIZE })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(MAX_PAGE_SIZE)
	take?: number;

	@ApiPropertyOptional({ type: () => Number, minimum: 0 })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(0)
	skip?: number;
}

/** `POST /reminders`. */
export class ReminderCreateDTO extends TaskAutomationOrganizationDTO implements IReminderCreateInput {
	@ApiProperty({ type: () => String, format: 'date-time' })
	@IsMomentInTime()
	remindAt!: string;

	@ApiProperty({ type: () => String, maxLength: REMINDER_LIMITS.title })
	@Transform(trimmed)
	@IsString()
	@IsNotEmpty()
	@MaxLength(REMINDER_LIMITS.title)
	title!: string;

	@ApiPropertyOptional({ type: () => String, maxLength: REMINDER_LIMITS.note, nullable: true })
	@IsOptional()
	@IsString()
	@MaxLength(REMINDER_LIMITS.note)
	note?: string | null;

	@ApiPropertyOptional({ type: () => String, description: 'The key of the type of the record it is about.' })
	@IsOptional()
	@IsString()
	recordType?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	recordId?: ID;

	@ApiPropertyOptional({ type: () => String, description: 'Who it is for; the person who sets it when left out.' })
	@IsOptional()
	@IsUUID()
	recipientUserId?: ID;
}

/** `PATCH /reminders/:id`: only the fields stated change. */
export class ReminderUpdateDTO extends TaskAutomationOrganizationDTO implements IReminderUpdateInput {
	@ApiPropertyOptional({ type: () => String, format: 'date-time' })
	@ValidateIf((_, value) => value !== undefined)
	@IsMomentInTime()
	remindAt?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: REMINDER_LIMITS.title })
	@ValidateIf((_, value) => value !== undefined)
	@Transform(trimmed)
	@IsString()
	@IsNotEmpty()
	@MaxLength(REMINDER_LIMITS.title)
	title?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: REMINDER_LIMITS.note, nullable: true })
	@IsOptional()
	@IsString()
	@MaxLength(REMINDER_LIMITS.note)
	note?: string | null;
}
