import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	ArrayMaxSize,
	IsArray,
	IsDateString,
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	MaxLength
} from 'class-validator';
import { ID, ITimeLogProjectMismatchQuery } from '@gauzy/contracts';
import { API_QUERY_LIMITS } from '../../../../api/query-ast';
import { IsBeforeDate } from '../../../../shared/validators';
import { TimeLogHistoryOrganizationQueryDTO } from './time-log-history-query.dto';

/**
 * The query of `GET /timesheet/time-log/report/project-mismatch`: the organization (one of the caller's), the period,
 * and optionally some members, some projects and the page.
 */
export class TimeLogProjectMismatchQueryDTO
	extends TimeLogHistoryOrganizationQueryDTO
	implements ITimeLogProjectMismatchQuery
{
	@ApiProperty({ type: () => Date, description: 'Entries started at or after it' })
	@IsNotEmpty()
	@IsDateString()
	@IsBeforeDate(TimeLogProjectMismatchQueryDTO, (it) => it.endDate, {
		message: 'Start date must be before to the end date'
	})
	readonly startDate: Date;

	@ApiProperty({ type: () => Date, description: 'Entries started before it' })
	@IsNotEmpty()
	@IsDateString()
	readonly endDate: Date;

	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(500)
	@IsUUID('all', { each: true })
	readonly employeeIds?: ID[];

	@ApiPropertyOptional({ type: () => String, isArray: true, description: 'The projects the entries are under now' })
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(500)
	@IsUUID('all', { each: true })
	readonly projectIds?: ID[];

	@ApiPropertyOptional({ type: () => String, description: '`nextCursor` of the page before' })
	@IsOptional()
	@IsString()
	@MaxLength(API_QUERY_LIMITS.cursorLength)
	readonly cursor?: string;
}
