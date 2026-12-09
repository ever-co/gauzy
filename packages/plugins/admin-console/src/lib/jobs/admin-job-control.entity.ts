import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { IAdminJobControl, ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity,
	VersionedColumn
} from '@gauzy/core';
import { MikroOrmAdminJobControlRepository } from './repository/mikro-orm-admin-job-control.repository';

/**
 * The operator's pause and schedule override of one job. An installation row: no tenant, no organization. A job
 * with no row runs as it declares.
 */
@ColumnIndex('UQ_admin_job_control_job', ['jobId'], { unique: true })
@MultiORMEntity('admin_job_control', { mikroOrmRepository: () => MikroOrmAdminJobControlRepository })
export class AdminJobControl extends TenantOrganizationBaseEntity implements IAdminJobControl {
	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	jobId: string;

	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	paused: boolean;

	/** A cron expression or `every:<ms>`; the declared schedule applies while it is empty. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	scheduleOverride?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	reason?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	changedById?: ID | null;

	/** Raised by every change; a change made against an older version is refused with 409. */
	@ApiProperty({ type: () => Number, default: 1 })
	@VersionedColumn()
	version: number;
}
