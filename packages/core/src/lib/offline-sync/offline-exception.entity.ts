import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	ID,
	IOfflineException,
	JsonData,
	OFFLINE_EXCEPTION_CODE_MAX_LENGTH,
	OFFLINE_OPERATION_KIND_MAX_LENGTH,
	OFFLINE_OWNER_TYPE_MAX_LENGTH,
	OfflineExceptionStatus
} from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, JsonColumn, MultiORMColumn, MultiORMEntity } from '../core/decorators/entity';
import { MikroOrmOfflineExceptionRepository } from './repository/mikro-orm-offline-exception.repository';

/**
 * An offline operation that could no longer apply, kept with the choices left until someone picks one.
 *
 * An operation raises at most one exception, so applying an interrupted operation again finds the exception it
 * already raised instead of raising a second one. The kind is copied from the operation, because the permission
 * to list and resolve an exception is the kind's.
 */
@ColumnIndex('UQ_offline_exception_operation', ['operationId'], { unique: true })
@ColumnIndex('IDX_offline_exception_owner_status', ['organizationId', 'ownerType', 'status'])
@MultiORMEntity('offline_exception', { mikroOrmRepository: () => MikroOrmOfflineExceptionRepository })
export class OfflineException extends TenantOrganizationBaseEntity implements IOfflineException {
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	operationId: ID;

	@ApiProperty({ type: () => String })
	@IsString()
	@MaxLength(OFFLINE_OPERATION_KIND_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: OFFLINE_OPERATION_KIND_MAX_LENGTH })
	kind: string;

	@ApiProperty({ type: () => String })
	@IsString()
	@MaxLength(OFFLINE_OWNER_TYPE_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: OFFLINE_OWNER_TYPE_MAX_LENGTH })
	ownerType: string;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	ownerId: ID;

	@ApiProperty({ type: () => String })
	@IsString()
	@MaxLength(OFFLINE_EXCEPTION_CODE_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: OFFLINE_EXCEPTION_CODE_MAX_LENGTH })
	reason: string;

	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<JsonData>({ nullable: true })
	detail?: JsonData;

	@ApiProperty({ type: () => [String] })
	@IsArray()
	@IsString({ each: true })
	@JsonColumn<string[]>({ nullable: false })
	choices: string[];

	@ApiProperty({ enum: OfflineExceptionStatus })
	@IsEnum(OfflineExceptionStatus)
	@MultiORMColumn({ type: 'varchar', length: 16, default: OfflineExceptionStatus.OPEN })
	status: OfflineExceptionStatus;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MaxLength(OFFLINE_EXCEPTION_CODE_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: OFFLINE_EXCEPTION_CODE_MAX_LENGTH, nullable: true })
	resolution?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	resolvedByUserId?: ID;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	resolvedAt?: Date;
}
