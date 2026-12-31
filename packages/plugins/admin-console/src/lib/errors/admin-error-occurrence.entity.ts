import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { IAdminErrorOccurrence, ID } from '@gauzy/contracts';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, SkipExport, TenantOrganizationBaseEntity } from '@gauzy/core';
import { MikroOrmAdminErrorOccurrenceRepository } from './repository/mikro-orm-admin-error-occurrence.repository';

/**
 * One time an error happened, with the tenant, organization and user it happened for, and the record, run or dead
 * letter it concerns. Secrets, tokens, cookies, request bodies and query strings are never stored, and the stack is
 * cut at 4 KB.
 */
@ColumnIndex('IDX_admin_error_occurrence_group_occurred', ['groupId', 'occurredAt'])
@ColumnIndex('IDX_admin_error_occurrence_tenant_occurred', ['tenantId', 'occurredAt'])
@ColumnIndex('IDX_admin_error_occurrence_trace', ['traceId'])
// The installation's own log: a group counts the errors of every tenant, and an occurrence needs its group.
@SkipExport()
@MultiORMEntity('admin_error_occurrence', { mikroOrmRepository: () => MikroOrmAdminErrorOccurrenceRepository })
export class AdminErrorOccurrence extends TenantOrganizationBaseEntity implements IAdminErrorOccurrence {
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	groupId: ID;

	@ApiProperty({ type: () => Date })
	@MultiORMColumn()
	occurredAt: Date;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	traceId?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	userId?: ID | null;

	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@MultiORMColumn({ type: 'int', nullable: true })
	httpStatus?: number | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 16 })
	@IsOptional()
	@IsString()
	@MaxLength(16)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	method?: string | null;

	/** The route the request matched, as declared; the requested path, redacted, when none matched. */
	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@IsOptional()
	@IsString()
	@MaxLength(512)
	@MultiORMColumn({ type: 'varchar', length: 512, nullable: true })
	path?: string | null;

	/** The kind of record the route names (`invoices`), when it names one by its id. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	recordType?: string | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	recordId?: string | null;

	/** The failed run of the job ledger. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	jobExecutionId?: ID | null;

	/** The delivery or queued job that exhausted its attempts. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	deadLetterId?: ID | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 40 })
	@IsOptional()
	@IsString()
	@MaxLength(40)
	@MultiORMColumn({ type: 'varchar', length: 40, nullable: true })
	release?: string | null;

	/** The error's type, normalised message and frames, at most 4 KB; read by the operator only. */
	@ApiPropertyOptional({ type: () => String, maxLength: 4096 })
	@IsOptional()
	@IsString()
	@MaxLength(4096)
	@MultiORMColumn({ type: 'varchar', length: 4096, nullable: true })
	stack?: string | null;
}
