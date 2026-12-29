import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsOptional, IsUUID } from 'class-validator';
import { ID, ITimeLogRefileInput } from '@gauzy/contracts';
import { TimeLogHistoryOrganizationQueryDTO } from './query/time-log-history-query.dto';

/** The most entries one refile takes. */
export const TIME_LOG_REFILE_MAX = 1000;

/**
 * The body of `POST /timesheet/time-log/refile-to-task-project`. The organization is always named and one of the
 * caller's: the route's guard asks its time tracking policy, and only its entries are read.
 */
export class RefileTimeLogsDTO extends TimeLogHistoryOrganizationQueryDTO implements ITimeLogRefileInput {
	@ApiProperty({ type: () => String, isArray: true, maxItems: TIME_LOG_REFILE_MAX })
	@IsArray()
	@ArrayNotEmpty()
	@ArrayMaxSize(TIME_LOG_REFILE_MAX)
	@IsUUID('all', { each: true })
	readonly timeLogIds: ID[];

	/** Only `false` writes: left out, the answer is a preview. */
	@ApiPropertyOptional({ type: () => Boolean, default: true })
	@IsOptional()
	@IsBoolean()
	readonly preview?: boolean;
}
