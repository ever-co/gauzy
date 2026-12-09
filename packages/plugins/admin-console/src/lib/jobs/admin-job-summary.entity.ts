import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { IAdminJobSummary, JobExecutionStatus } from '@gauzy/contracts';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { MikroOrmAdminJobSummaryRepository } from './repository/mikro-orm-admin-job-summary.repository';

/**
 * Per job: its last run, its next run and its runs and failures over 14 days, kept from the run ledger so the jobs
 * list reads one row per job instead of the ledger. An installation row: no tenant, no organization.
 */
@ColumnIndex('UQ_admin_job_summary_job', ['jobId'], { unique: true })
@MultiORMEntity('admin_job_summary', { mikroOrmRepository: () => MikroOrmAdminJobSummaryRepository })
export class AdminJobSummary extends TenantOrganizationBaseEntity implements IAdminJobSummary {
	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	jobId: string;

	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	jobName: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	ownerPlugin?: string | null;

	/** The schedule the job declares: a cron expression or `every:<ms>`. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	scheduleDeclared?: string | null;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@MultiORMColumn({ nullable: true })
	lastRunAt?: Date | null;

	@ApiPropertyOptional({ type: () => String, enum: JobExecutionStatus })
	@IsOptional()
	@MultiORMColumn({ type: 'varchar', length: 24, nullable: true })
	lastStatus?: JobExecutionStatus | null;

	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', nullable: true })
	lastDurationMs?: number | null;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@MultiORMColumn({ nullable: true })
	nextRunAt?: Date | null;

	/**
	 * Runs that started in the last 14 days and whose first attempt has ended, each counted once whatever its retries.
	 * A run belongs to the 14 days it started in, so its failure is counted in the same period as the run.
	 */
	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	runs14d: number;

	/** Of those, the runs whose last attempt failed. */
	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	failures14d: number;

	/** Runs that failed one after another since the last run that succeeded. */
	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	consecutiveFailures: number;
}
