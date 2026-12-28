import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, IsUUID } from 'class-validator';
import { DecimalString, IBillOfMaterialsLine, ID, StructureRateSource } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMOneToMany,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, PERCENT_COLUMN, RATE_COLUMN } from '../../manufacturing-columns';
import { BillOfMaterialsLineRule } from './bill-of-materials-line-rule.entity';
import { BillOfMaterialsOperation } from './bill-of-materials-operation.entity';
import { BillOfMaterialsSubstitute } from './bill-of-materials-substitute.entity';
import { BillOfMaterials } from './bill-of-materials.entity';
import { MikroOrmBillOfMaterialsLineRepository } from './repository/mikro-orm-bill-of-materials-line.repository';

/** One component of a structure (`bill_of_materials_line`). */
@MultiORMEntity('bill_of_materials_line', { mikroOrmRepository: () => MikroOrmBillOfMaterialsLineRepository })
@ColumnIndex('IDX_bill_of_materials_line_structure_position', ['billOfMaterialsId', 'position'])
export class BillOfMaterialsLine extends TenantOrganizationBaseEntity implements IBillOfMaterialsLine {
	@ApiProperty({ type: () => Number })
	@IsOptional()
	@IsInt()
	@MultiORMColumn({ type: 'integer', default: 0 })
	position!: number;

	/** The component. On a template line with rules, a variant of the item whose variants the rules choose from. */
	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@ColumnIndex('IDX_bill_of_materials_line_variant')
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	/** Per yielded quantity of the structure. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN })
	quantity!: DecimalString;

	/** The quantity in the component's stock unit, set by the server. */
	@ApiProperty({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN })
	stockQuantity!: DecimalString;

	/** The unit of the quantity; none means the component's stock unit. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	unitId?: ID | null;

	/** Its share of the batch, on a structure stated in percentages. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...PERCENT_COLUMN, nullable: true })
	percent?: DecimalString | null;

	/** Takes what the other percentages leave; at most one line does. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isBalance!: boolean;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sourceWarehouseId?: ID | null;

	/** Read as a stocked or bought item, and not exploded. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	keepAsStocked!: boolean;

	/** Never issued from own stock, as a component the subcontractor supplies. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isCustomerSupplied!: boolean;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isSubcontractorSupplied!: boolean;

	/** Kept for cost and planning, and left out of production movements. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isNotIssued!: boolean;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	allowsSubstitutes!: boolean;

	/** Per unit of the component in the structure's currency, set by the last costing as the amounts are. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...RATE_COLUMN, nullable: true })
	rate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	amount?: DecimalString | null;

	/** The amount in the organization's currency. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	orgAmount?: DecimalString | null;

	@ApiPropertyOptional({ enum: StructureRateSource, readOnly: true })
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	rateSource?: StructureRateSource | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	note?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => BillOfMaterials, (structure) => structure.lines, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	billOfMaterials?: BillOfMaterials;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: BillOfMaterialsLine) => it.billOfMaterials)
	@MultiORMColumn({ relationId: true })
	billOfMaterialsId!: ID;

	/** The structure of a sub-assembly; none takes the component's effective default. */
	@MultiORMManyToOne(() => BillOfMaterials, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	subStructure?: BillOfMaterials | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@RelationId((it: BillOfMaterialsLine) => it.subStructure)
	@ColumnIndex('IDX_bill_of_materials_line_sub_structure')
	@MultiORMColumn({ nullable: true, relationId: true })
	subStructureId?: ID | null;

	/** The operation of the same structure that consumes it. */
	@MultiORMManyToOne(() => BillOfMaterialsOperation, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	structureOperation?: BillOfMaterialsOperation | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@RelationId((it: BillOfMaterialsLine) => it.structureOperation)
	@ColumnIndex('IDX_bill_of_materials_line_structure_operation')
	@MultiORMColumn({ nullable: true, relationId: true })
	structureOperationId?: ID | null;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	@MultiORMOneToMany(() => BillOfMaterialsSubstitute, (substitute) => substitute.line)
	substitutes?: BillOfMaterialsSubstitute[];

	@MultiORMOneToMany(() => BillOfMaterialsLineRule, (rule) => rule.line)
	rules?: BillOfMaterialsLineRule[];
}
