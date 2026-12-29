import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import { DecimalString, ID, IRoutingOperation, StructureRunBasis } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN } from '../../manufacturing-columns';
import { ManufacturingOperation } from './manufacturing-operation.entity';
import { MikroOrmRoutingOperationRepository } from './repository/mikro-orm-routing-operation.repository';
import { Routing } from './routing.entity';

/** An operation on a routing (`routing_operation`), with its place and times. */
@MultiORMEntity('routing_operation', { mikroOrmRepository: () => MikroOrmRoutingOperationRepository })
@ColumnIndex('IDX_routing_operation_routing_position', ['routingId', 'position'])
export class RoutingOperation extends TenantOrganizationBaseEntity implements IRoutingOperation {
	/** From 1, with no number skipped; operations that share a number run in parallel. */
	@ApiProperty({ type: () => Number, minimum: 1 })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer' })
	sequence!: number;

	/** A work center or a group of them, of the shop floor. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	workCentreId?: ID | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	workCentreGroupId?: ID | null;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	setupMinutes!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	runMinutes!: DecimalString;

	/** The units of one batch, read when the run minutes are stated per batch. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 1 })
	batchSize!: DecimalString;

	@ApiProperty({ enum: StructureRunBasis })
	@IsOptional()
	@IsEnum(StructureRunBasis)
	@MultiORMColumn({ type: 'varchar', length: 8, default: StructureRunBasis.UNIT })
	runBasis!: StructureRunBasis;

	/** Takes the same time whatever the quantity. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isFixedTime!: boolean;

	@ApiProperty({ type: () => Number })
	@IsOptional()
	@IsInt()
	@MultiORMColumn({ type: 'integer', default: 0 })
	position!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => Routing, (routing) => routing.operations, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	routing?: Routing;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: RoutingOperation) => it.routing)
	@MultiORMColumn({ relationId: true })
	routingId!: ID;

	/** An operation a routing uses cannot be deleted. */
	@MultiORMManyToOne(() => ManufacturingOperation, { nullable: false, onDelete: 'RESTRICT' })
	@JoinColumn()
	operation?: ManufacturingOperation;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: RoutingOperation) => it.operation)
	@ColumnIndex('IDX_routing_operation_operation')
	@MultiORMColumn({ relationId: true })
	operationId!: ID;
}
