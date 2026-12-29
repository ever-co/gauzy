import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, ID, IManufacturingOperationStep } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN } from '../../manufacturing-columns';
import { ManufacturingOperation } from './manufacturing-operation.entity';
import { MikroOrmManufacturingOperationStepRepository } from './repository/mikro-orm-manufacturing-operation-step.repository';

/** One timed step of an operation (`manufacturing_operation_step`). */
@MultiORMEntity('manufacturing_operation_step', {
	mikroOrmRepository: () => MikroOrmManufacturingOperationStepRepository
})
@ColumnIndex('IDX_manufacturing_operation_step_operation_position', ['operationId', 'position'])
export class ManufacturingOperationStep extends TenantOrganizationBaseEntity implements IManufacturingOperationStep {
	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name!: string;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	minutes!: DecimalString;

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

	@MultiORMManyToOne(() => ManufacturingOperation, (operation) => operation.steps, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	operation?: ManufacturingOperation;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: ManufacturingOperationStep) => it.operation)
	@MultiORMColumn({ relationId: true })
	operationId!: ID;
}
