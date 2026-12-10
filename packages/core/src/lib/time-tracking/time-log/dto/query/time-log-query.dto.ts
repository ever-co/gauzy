import { ApiPropertyOptional, IntersectionType, OmitType, PickType } from '@nestjs/swagger';
import { IsArray, IsEnum, IsOptional, IsString, IsTimeZone, IsUUID } from 'class-validator';
import { Transform, TransformFnParams } from 'class-transformer';
import { ID, IGetTimeLogReportInput, ITimesheet, ReportGroupFilterEnum } from '@gauzy/contracts';
import { parseToBoolean } from '@gauzy/utils';
import { BaseQueryDTO } from '../../../../core/dto/base-query.dto';
import { FiltersQueryDTO, RelationsQueryDTO, SelectorsQueryDTO } from '../../../../shared/dto';

/**
 * Get time log request DTO validation
 */
export class TimeLogQueryDTO
	extends IntersectionType(FiltersQueryDTO, IntersectionType(SelectorsQueryDTO, RelationsQueryDTO))
	implements IGetTimeLogReportInput
{
	@ApiPropertyOptional({ type: () => String, enum: ReportGroupFilterEnum })
	@IsOptional()
	@IsEnum(ReportGroupFilterEnum)
	readonly groupBy: ReportGroupFilterEnum;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	readonly timesheetId: ITimesheet['id'];

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@IsTimeZone()
	readonly timeZone: string;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly isEdited: boolean;

	@ApiPropertyOptional({ type: () => Boolean, description: 'Count billable time logs only' })
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly billableOnly: boolean;

	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			"With teamIds, also count the time the members of the caller's teams logged without a team. The daily report " +
			"then states each row's organizationTeamId, null for that time."
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly includeTimeWithoutTeam: boolean;

	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Leave out the time a live invoice bills: a time log whose invoice line is not removed and belongs to an ' +
			'invoice that is neither removed nor void, nor a rejected estimate. Without it, every log is counted, ' +
			'invoiced or not.'
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly notInvoiced: boolean;

	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Keep breaks (time logs of type BREAK) in the entry list and the daily chart. Without it they are left out, ' +
			'as before breaks existed; a total of worked time never counts them.'
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly includeBreaks: boolean;

	@ApiPropertyOptional({
		type: () => String,
		isArray: true,
		description: "Keep the time logs that carry one of these tags (the log's own tags, not its task's)."
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => toList(value))
	@IsArray()
	@IsUUID('all', { each: true })
	readonly tagIds: ID[];

	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Keep the time logs that carry no tag: alone, only those; with tagIds, those as well as the logs carrying one of the tags.'
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly untagged: boolean;
}

/**
 * A list sent in a query string: `tagIds[]=a&tagIds[]=b` arrives as a list, `tagIds=a` as one value.
 *
 * @param value The value the query string holds.
 * @returns The value as a list.
 */
function toList(value: unknown): unknown {
	const isListOrNothing = value === undefined || value === null || Array.isArray(value);
	if (isListOrNothing) {
		return value;
	}
	return [value];
}

/**
 * The budget limit routes count every log against the budget through their own queries: `billableOnly`,
 * `includeTimeWithoutTeam`, `notInvoiced` and the tag filters are not offered there, and the whitelist drops them if
 * sent.
 */
export class TimeLogBudgetQueryDTO extends OmitType(TimeLogQueryDTO, [
	'billableOnly',
	'includeTimeWithoutTeam',
	'notInvoiced',
	'includeBreaks',
	'tagIds',
	'untagged'
] as const) {}

/**
 * Asks the client rates each time log keeps. Offered on the entry list and the daily report only; every other time
 * log read drops it.
 */
export class ClientRatesQueryDTO {
	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'State the client rates each log keeps (clientRates) and whether it keeps its rates (ratesStored). Answered ' +
			'to an admin, or to a manager of every project named in projectIds; anyone else gets 403. Without it, the ' +
			'answer is unchanged.'
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly withClientRates?: boolean;
}

/** The daily report's query: the filters above, and the client rates on request. */
export class TimeLogDailyReportQueryDTO extends IntersectionType(TimeLogQueryDTO, ClientRatesQueryDTO) {}

/**
 * Asks the entry list for the time logs that hold no time slot as well. Offered on the entry list only; every other
 * time log read drops it, so no report, total or statistic changes.
 */
export class SlotlessLogsQueryDTO {
	@ApiPropertyOptional({
		type: () => Boolean,
		description:
			'Also list the worked time logs that hold no time slot (imported or restored time, a timer that has not sent ' +
			'its first slot), as the project and client budgets count them. With activityLevel, the list still keeps to ' +
			'the logs with a slot in that range. Without it, the answer is unchanged.'
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) => parseToBoolean(value))
	readonly includeSlotless?: boolean;
}

/**
 * Get time log list request DTO validation: the filters above plus an optional page (`take`, and
 * `skip` as a 1-based page number), the client rates on request and the logs without a time slot on request. Without
 * `take` the whole list is returned, as the timesheet and dashboard clients that sum it expect.
 */
export class TimeLogListQueryDTO extends IntersectionType(
	TimeLogQueryDTO,
	IntersectionType(
		PickType(BaseQueryDTO, ['take', 'skip']),
		IntersectionType(ClientRatesQueryDTO, SlotlessLogsQueryDTO)
	)
) {}
