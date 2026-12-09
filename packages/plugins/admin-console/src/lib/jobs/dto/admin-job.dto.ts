import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
	IsBoolean,
	IsDate,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsOptional,
	IsString,
	Max,
	MaxLength,
	Min
} from 'class-validator';
import { JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { JobExecutionService } from '@gauzy/core';
import { IAdminJobControlChange } from '../admin-job-control.service';
import { IAdminJobRunsFilter } from '../admin-jobs.types';
import { JOB_SCHEDULE_MAX_LENGTH } from '../job-schedule';

/** The longest reason a control change keeps. */
export const JOB_CONTROL_REASON_MAX_LENGTH = 1_000;

/** `PUT /admin/jobs/:jobId/control`: pause or resume, set or clear the schedule override, with the version read. */
export class AdminJobControlDTO implements IAdminJobControlChange {
	@ApiPropertyOptional({ type: () => Boolean, description: 'Pause (true) or resume (false); left out, unchanged.' })
	@IsOptional()
	@IsBoolean()
	paused?: boolean;

	@ApiPropertyOptional({
		type: () => String,
		nullable: true,
		maxLength: JOB_SCHEDULE_MAX_LENGTH,
		description: 'A cron expression or every:<ms>; null or empty clears it; left out, unchanged.'
	})
	@IsOptional()
	@IsString()
	@MaxLength(JOB_SCHEDULE_MAX_LENGTH)
	scheduleOverride?: string | null;

	@ApiProperty({ type: () => String, maxLength: JOB_CONTROL_REASON_MAX_LENGTH })
	@IsString()
	@IsNotEmpty()
	@MaxLength(JOB_CONTROL_REASON_MAX_LENGTH)
	reason: string;

	@ApiProperty({
		type: () => Number,
		minimum: 0,
		description: 'The version the change was made against; 0 for a job never controlled.'
	})
	@IsInt()
	@Min(0)
	version: number;
}

/** `GET /admin/jobs/:jobId/runs`: a page of the job's attempts, newest first. */
export class AdminJobRunsQueryDTO implements IAdminJobRunsFilter {
	@ApiPropertyOptional({ type: () => String, enum: JobExecutionStatus })
	@IsOptional()
	@IsEnum(JobExecutionStatus)
	status?: JobExecutionStatus;

	@ApiPropertyOptional({ type: () => String, enum: JobTrigger })
	@IsOptional()
	@IsEnum(JobTrigger)
	trigger?: JobTrigger;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@Type(() => Date)
	@IsDate()
	startedAfter?: Date;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@Type(() => Date)
	@IsDate()
	startedBefore?: Date;

	@ApiPropertyOptional({ type: () => Number, minimum: 1, maximum: JobExecutionService.MAX_PAGE_SIZE })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(JobExecutionService.MAX_PAGE_SIZE)
	limit?: number;

	@ApiPropertyOptional({ type: () => Number, minimum: 0 })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(0)
	offset?: number;
}
