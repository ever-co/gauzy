import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { AdminJobRunRequestStatus, IAdminJobRunRequest, ID } from '@gauzy/contracts';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { MikroOrmAdminJobRunRequestRepository } from './repository/mikro-orm-admin-job-run-request.repository';

/**
 * An operator's request to run a job now. The process that holds the job takes it and runs the job; the request
 * stays as the record of who asked and which run it started. An installation row: no tenant, no organization.
 */
@ColumnIndex('UQ_admin_job_run_request_idempotency_key', ['idempotencyKey'], { unique: true })
@ColumnIndex('IDX_admin_job_run_request_status_created', ['status', 'createdAt'])
@MultiORMEntity('admin_job_run_request', { mikroOrmRepository: () => MikroOrmAdminJobRunRequestRepository })
export class AdminJobRunRequest extends TenantOrganizationBaseEntity implements IAdminJobRunRequest {
	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	jobId: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	requestedById?: ID | null;

	@ApiProperty({ type: () => String, enum: AdminJobRunRequestStatus, default: AdminJobRunRequestStatus.PENDING })
	@IsEnum(AdminJobRunRequestStatus)
	@MultiORMColumn({ type: 'varchar', length: 16, default: AdminJobRunRequestStatus.PENDING })
	status: AdminJobRunRequestStatus;

	@ApiPropertyOptional({ type: () => String, maxLength: 128 })
	@IsOptional()
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128, nullable: true })
	takenByNode?: string | null;

	/** The ledger row of the run it started. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	executionId?: ID | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	idempotencyKey?: string | null;
}
