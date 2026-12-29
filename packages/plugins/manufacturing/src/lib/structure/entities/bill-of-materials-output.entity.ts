import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import {
	DecimalString,
	IBillOfMaterialsOutput,
	ID,
	StructureOutputKind,
	StructureOutputValuation
} from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, PERCENT_COLUMN } from '../../manufacturing-columns';
import { BillOfMaterialsOperation } from './bill-of-materials-operation.entity';
import { BillOfMaterials } from './bill-of-materials.entity';
import { MikroOrmBillOfMaterialsOutputRepository } from './repository/mikro-orm-bill-of-materials-output.repository';

/** A co-product, by-product, scrap or extra output of a structure (`bill_of_materials_output`). */
@MultiORMEntity('bill_of_materials_output', { mikroOrmRepository: () => MikroOrmBillOfMaterialsOutputRepository })
@ColumnIndex('UQ_bill_of_materials_output_structure_variant_kind', ['billOfMaterialsId', 'variantId', 'kind'], {
	unique: true
})
export class BillOfMaterialsOutput extends TenantOrganizationBaseEntity implements IBillOfMaterialsOutput {
	@ApiProperty({ enum: StructureOutputKind })
	@IsEnum(StructureOutputKind)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	kind!: StructureOutputKind;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@ColumnIndex('IDX_bill_of_materials_output_variant')
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN })
	quantity!: DecimalString;

	/** The unit of the quantity; none means the item's stock unit. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	unitId?: ID | null;

	/** Below 100. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...PERCENT_COLUMN, default: 0 })
	processLossPercent!: DecimalString;

	@ApiProperty({ enum: StructureOutputValuation })
	@IsOptional()
	@IsEnum(StructureOutputValuation)
	@MultiORMColumn({ type: 'varchar', length: 16, default: StructureOutputValuation.ITEM_RATE })
	valuation!: StructureOutputValuation;

	/** Its cost, when it is stated. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	statedCost?: DecimalString | null;

	/** Its percent of the component cost, when it is valued by a share. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...PERCENT_COLUMN, nullable: true })
	sharePercent?: DecimalString | null;

	/** What it takes off the cost of the structure, set by the last costing. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	cost?: DecimalString | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => BillOfMaterials, (structure) => structure.outputs, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	billOfMaterials?: BillOfMaterials;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: BillOfMaterialsOutput) => it.billOfMaterials)
	@MultiORMColumn({ relationId: true })
	billOfMaterialsId!: ID;

	/** The operation of the same structure that yields it. */
	@MultiORMManyToOne(() => BillOfMaterialsOperation, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	structureOperation?: BillOfMaterialsOperation | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@RelationId((it: BillOfMaterialsOutput) => it.structureOperation)
	@ColumnIndex('IDX_bill_of_materials_output_structure_operation')
	@MultiORMColumn({ nullable: true, relationId: true })
	structureOperationId?: ID | null;
}
