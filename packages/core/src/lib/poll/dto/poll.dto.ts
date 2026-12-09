import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
	ArrayMaxSize,
	ArrayMinSize,
	IsArray,
	IsBoolean,
	IsDate,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	MaxLength,
	Min
} from 'class-validator';
import { BaseEntityEnum, ID, IPollCreateInput, IPollHostFindInput, IPollVoteInput } from '@gauzy/contracts';
import { MAX_POLL_OPTIONS, MIN_POLL_OPTIONS } from '../poll.rules';

/** The longest question a poll asks. */
export const MAX_POLL_QUESTION_LENGTH = 1000;
/** The longest label an option carries, its column's length. */
export const MAX_POLL_OPTION_LENGTH = 255;

/** The host record whose polls are read: `GET /polls?entity=&entityId=`. */
export class PollHostQueryDTO implements IPollHostFindInput {
	@ApiProperty({ enum: BaseEntityEnum })
	@IsEnum(BaseEntityEnum)
	entity: BaseEntityEnum;

	@ApiProperty({ type: () => String })
	@IsUUID()
	entityId: ID;
}

/** A new poll on a host record: `POST /polls`. */
export class CreatePollDTO extends PollHostQueryDTO implements IPollCreateInput {
	@ApiProperty({ type: () => String, maxLength: MAX_POLL_QUESTION_LENGTH })
	@IsString()
	@IsNotEmpty()
	@MaxLength(MAX_POLL_QUESTION_LENGTH)
	question: string;

	@ApiProperty({ type: () => [String], minItems: MIN_POLL_OPTIONS, maxItems: MAX_POLL_OPTIONS })
	@IsArray()
	@ArrayMinSize(MIN_POLL_OPTIONS)
	@ArrayMaxSize(MAX_POLL_OPTIONS)
	@IsString({ each: true })
	@MaxLength(MAX_POLL_OPTION_LENGTH, { each: true })
	options: string[];

	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	multiple?: boolean;

	@ApiPropertyOptional({ type: () => Number, minimum: 1 })
	@IsOptional()
	@IsInt()
	@Min(1)
	maxChoices?: number | null;

	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	anonymous?: boolean;

	@ApiPropertyOptional({ type: () => Boolean, default: true })
	@IsOptional()
	@IsBoolean()
	allowChange?: boolean;

	@ApiPropertyOptional({ type: () => Boolean, default: false })
	@IsOptional()
	@IsBoolean()
	resultsAfterClose?: boolean;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@Type(() => Date)
	@IsDate()
	closesAt?: Date | null;
}

/** A ballot: `POST /polls/:id/vote`. No option withdraws the vote. */
export class VotePollDTO implements IPollVoteInput {
	@ApiProperty({ type: () => [String], maxItems: MAX_POLL_OPTIONS })
	@IsArray()
	@ArrayMaxSize(MAX_POLL_OPTIONS)
	@IsUUID('all', { each: true })
	optionIds: ID[];
}
