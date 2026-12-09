import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import {
	AdminProcessKind,
	IAdminHeartbeatJob,
	IAdminHeartbeatPlugin,
	IAdminHeartbeatQueue,
	IAdminWorkerHeartbeat
} from '@gauzy/contracts';
import { ColumnIndex, JsonColumn, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { MikroOrmAdminWorkerHeartbeatRepository } from './repository/mikro-orm-admin-worker-heartbeat.repository';

/**
 * A process's latest report: the jobs it registered, the queues it serves and the plugins it loaded, with the
 * instant it last reported. One row per process, rewritten on each report. An installation row: no tenant, no
 * organization.
 */
@ColumnIndex('UQ_admin_worker_heartbeat_node', ['nodeId'], { unique: true })
@ColumnIndex('IDX_admin_worker_heartbeat_last_seen', ['lastSeenAt'])
@MultiORMEntity('admin_worker_heartbeat', { mikroOrmRepository: () => MikroOrmAdminWorkerHeartbeatRepository })
export class AdminWorkerHeartbeat extends TenantOrganizationBaseEntity implements IAdminWorkerHeartbeat {
	/** The process, as the run ledger names it on the runs it opens. */
	@ApiProperty({ type: () => String, maxLength: 128 })
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128 })
	nodeId: string;

	@ApiProperty({ type: () => String, enum: AdminProcessKind })
	@IsEnum(AdminProcessKind)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	processKind: AdminProcessKind;

	@ApiPropertyOptional({ type: () => String, maxLength: 40 })
	@IsOptional()
	@IsString()
	@MaxLength(40)
	@MultiORMColumn({ type: 'varchar', length: 40, nullable: true })
	release?: string | null;

	@ApiProperty({ type: () => Date })
	@MultiORMColumn()
	startedAt: Date;

	@ApiProperty({ type: () => Date })
	@MultiORMColumn()
	lastSeenAt: Date;

	@ApiPropertyOptional({ type: () => Object, isArray: true })
	@IsOptional()
	@JsonColumn<IAdminHeartbeatJob[]>({ nullable: true })
	jobs?: IAdminHeartbeatJob[] | null;

	@ApiPropertyOptional({ type: () => Object, isArray: true })
	@IsOptional()
	@JsonColumn<IAdminHeartbeatQueue[]>({ nullable: true })
	queues?: IAdminHeartbeatQueue[] | null;

	@ApiPropertyOptional({ type: () => Object, isArray: true })
	@IsOptional()
	@JsonColumn<IAdminHeartbeatPlugin[]>({ nullable: true })
	plugins?: IAdminHeartbeatPlugin[] | null;
}
