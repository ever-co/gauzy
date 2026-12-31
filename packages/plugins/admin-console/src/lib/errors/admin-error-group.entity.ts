import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { AdminErrorKind, AdminErrorStatus, IAdminErrorGroup } from '@gauzy/contracts';
import {
	ColumnIndex,
	ColumnNumericTransformerPipe,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	SkipExport,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmAdminErrorGroupRepository } from './repository/mikro-orm-admin-error-group.repository';

/**
 * A kind of error, by fingerprint: its type, its normalised message and its top frames. It counts its occurrences and
 * the tenants they came from. An installation row: no tenant, no organization; each occurrence names its own.
 */
@ColumnIndex('UQ_admin_error_group_fingerprint', ['fingerprint'], { unique: true })
@ColumnIndex('IDX_admin_error_group_status_last_seen', ['status', 'lastSeenAt'])
// The installation's own log: a group counts the errors of every tenant, and an occurrence needs its group.
@SkipExport()
@MultiORMEntity('admin_error_group', { mikroOrmRepository: () => MikroOrmAdminErrorGroupRepository })
export class AdminErrorGroup extends TenantOrganizationBaseEntity implements IAdminErrorGroup {
	/** SHA-256, hex: the table holds it as `char(64)`. */
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	fingerprint: string;

	@ApiProperty({ type: () => String, enum: AdminErrorKind })
	@IsEnum(AdminErrorKind)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	kind: AdminErrorKind;

	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	errorType: string;

	/** The normalised message: what a client sent is replaced by placeholders. */
	@ApiProperty({ type: () => String, maxLength: 512 })
	@IsString()
	@MaxLength(512)
	@MultiORMColumn({ type: 'varchar', length: 512 })
	message: string;

	/** The method and route of the first occurrence, or the job. */
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	routeOrJob?: string | null;

	@ApiProperty({ type: () => String, enum: AdminErrorStatus, default: AdminErrorStatus.NEW })
	@IsEnum(AdminErrorStatus)
	@MultiORMColumn({ type: 'varchar', length: 16, default: AdminErrorStatus.NEW })
	status: AdminErrorStatus;

	@ApiPropertyOptional({ type: () => String, maxLength: 40 })
	@IsOptional()
	@IsString()
	@MaxLength(40)
	@MultiORMColumn({ type: 'varchar', length: 40, nullable: true })
	resolvedInRelease?: string | null;

	@ApiProperty({ type: () => Date })
	@MultiORMColumn()
	firstSeenAt: Date;

	@ApiProperty({ type: () => Date })
	@MultiORMColumn()
	lastSeenAt: Date;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'bigint', default: 0, transformer: new ColumnNumericTransformerPipe() })
	count: number;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int', default: 0 })
	tenantsAffected: number;

	/** The releases it occurred in, oldest first. */
	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@JsonColumn<string[]>({ nullable: true })
	releases?: string[] | null;
}
