import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsUUID, Min } from 'class-validator';
import {
	DecimalString,
	IBillOfMaterialsOperation,
	ID,
	StructureMaterialSource,
	StructureRunBasis
} from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, RATE_COLUMN } from '../../manufacturing-columns';
import { BillOfMaterials } from './bill-of-materials.entity';
import { ManufacturingOperation } from './manufacturing-operation.entity';
import { MikroOrmBillOfMaterialsOperationRepository } from './repository/mikro-orm-bill-of-materials-operation.repository';

/**
 * An operation on one structure (`bill_of_materials_operation`), with its place, its times, where its materials come
 * from and, when it has one, the intermediate item it yields.
 */
@MultiORMEntity('bill_of_materials_operation', {
	mikroOrmRepository: () => MikroOrmBillOfMaterialsOperationRepository
})
@ColumnIndex('IDX_bill_of_materials_operation_structure_position', ['billOfMaterialsId', 'position'])
export class BillOfMaterialsOperation extends TenantOrganizationBaseEntity implements IBillOfMaterialsOperation {
	/** From 1, with no number skipped; operations that share a number run in parallel. */
	@ApiProperty({ type: () => Number, minimum: 1 })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer' })
	sequence!: number;

	@ApiProperty({ type: () => Number })
	@IsOptional()
	@IsInt()
	@MultiORMColumn({ type: 'integer', default: 0 })
	position!: number;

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

	/** The rate per hour of its work center, with the labor, machine and overhead parts when it splits its rate. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...RATE_COLUMN, nullable: true })
	hourlyRate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...RATE_COLUMN, nullable: true })
	labourRate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...RATE_COLUMN, nullable: true })
	machineRate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...RATE_COLUMN, nullable: true })
	overheadRate?: DecimalString | null;

	/** Its operating cost for the yielded quantity, set by the last costing. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	cost?: DecimalString | null;

	/** None takes the structure's issue mode, then the organization's default. */
	@ApiPropertyOptional({ enum: StructureMaterialSource })
	@IsOptional()
	@IsEnum(StructureMaterialSource)
	@MultiORMColumn({ type: 'varchar', length: 20, nullable: true })
	materialSource?: StructureMaterialSource | null;

	/** Where its work in progress stands. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	wipWarehouseId?: ID | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	outputWarehouseId?: ID | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sourceWarehouseId?: ID | null;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isSubcontracted!: boolean;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	inspectionRequired!: boolean;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	inspectionTemplateId?: ID | null;

	/** How many units one operation card covers; none takes the operation's. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	cardBatchSize?: DecimalString | null;

	/** The intermediate item it yields. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	stepOutputVariantId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	stepOutputQuantity?: DecimalString | null;

	/** Whether it yields the item of the structure; exactly one last operation does. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isFinalStep!: boolean;

	/** When it splits its output into pieces. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	weightPerPiece?: DecimalString | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => BillOfMaterials, (structure) => structure.operations, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	billOfMaterials?: BillOfMaterials;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: BillOfMaterialsOperation) => it.billOfMaterials)
	@MultiORMColumn({ relationId: true })
	billOfMaterialsId!: ID;

	/** An operation a structure uses cannot be deleted. */
	@MultiORMManyToOne(() => ManufacturingOperation, { nullable: false, onDelete: 'RESTRICT' })
	@JoinColumn()
	operation?: ManufacturingOperation;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: BillOfMaterialsOperation) => it.operation)
	@ColumnIndex('IDX_bill_of_materials_operation_operation')
	@MultiORMColumn({ relationId: true })
	operationId!: ID;

	/** The structure of the intermediate item. */
	@MultiORMManyToOne(() => BillOfMaterials, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	stepOutputStructure?: BillOfMaterials | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@RelationId((it: BillOfMaterialsOperation) => it.stepOutputStructure)
	@ColumnIndex('IDX_bill_of_materials_operation_step_output_structure')
	@MultiORMColumn({ nullable: true, relationId: true })
	stepOutputStructureId?: ID | null;

	/** Another structure its materials are taken from. */
	@MultiORMManyToOne(() => BillOfMaterials, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	stepMaterialStructure?: BillOfMaterials | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@RelationId((it: BillOfMaterialsOperation) => it.stepMaterialStructure)
	@ColumnIndex('IDX_bill_of_materials_operation_step_material_structure')
	@MultiORMColumn({ nullable: true, relationId: true })
	stepMaterialStructureId?: ID | null;
}
