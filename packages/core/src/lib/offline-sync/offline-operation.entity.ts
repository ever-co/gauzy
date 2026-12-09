import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsInt, IsObject, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import {
	ID,
	IOfflineOperation,
	IOfflineOperationResult,
	OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH,
	OFFLINE_DEVICE_ID_MAX_LENGTH,
	OFFLINE_OPERATION_KIND_MAX_LENGTH,
	OFFLINE_OWNER_TYPE_MAX_LENGTH,
	OfflineOperationOutcome
} from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, JsonColumn, MultiORMColumn, MultiORMEntity } from '../core/decorators/entity';
import { MikroOrmOfflineOperationRepository } from './repository/mikro-orm-offline-operation.repository';

/**
 * One action a device captured offline, as it was received.
 *
 * The client operation id is unique in the tenant, which is what makes an operation sent twice the same
 * operation: the row outlives the retry key it was applied under, so a batch replayed after the key's retention
 * still applies nothing twice.
 */
@ColumnIndex('UQ_offline_operation_client_operation', ['tenantId', 'clientOperationId'], { unique: true })
@ColumnIndex('IDX_offline_operation_owner_sequence', ['ownerType', 'ownerId', 'sequence'])
@MultiORMEntity('offline_operation', { mikroOrmRepository: () => MikroOrmOfflineOperationRepository })
export class OfflineOperation extends TenantOrganizationBaseEntity implements IOfflineOperation {
	@ApiProperty({ type: () => String })
	@IsString()
	@MaxLength(OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH })
	clientOperationId: string;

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
	@MaxLength(OFFLINE_DEVICE_ID_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: OFFLINE_DEVICE_ID_MAX_LENGTH })
	deviceId: string;

	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'int' })
	sequence: number;

	@ApiProperty({ type: () => Object })
	@IsObject()
	@JsonColumn<Record<string, unknown>>({ nullable: false })
	payload: Record<string, unknown>;

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@MultiORMColumn()
	capturedAt: Date;

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@MultiORMColumn()
	receivedAt: Date;

	@ApiPropertyOptional({ enum: OfflineOperationOutcome })
	@IsOptional()
	@IsEnum(OfflineOperationOutcome)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	outcome?: OfflineOperationOutcome;

	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<IOfflineOperationResult>({ nullable: true })
	result?: IOfflineOperationResult;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	error?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	idempotencyKeyId?: ID;
}
