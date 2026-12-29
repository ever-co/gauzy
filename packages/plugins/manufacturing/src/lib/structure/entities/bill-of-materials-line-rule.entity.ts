import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsObject, IsOptional, IsUUID } from 'class-validator';
import { IBillOfMaterialsLineRule, ID, StructureLineRuleMode } from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { BillOfMaterialsLine } from './bill-of-materials-line.entity';
import { MikroOrmBillOfMaterialsLineRuleRepository } from './repository/mikro-orm-bill-of-materials-line-rule.repository';

/**
 * How a line of a template finds its component for the variant being made, by one attribute of the catalog
 * (`bill_of_materials_line_rule`).
 */
@MultiORMEntity('bill_of_materials_line_rule', {
	mikroOrmRepository: () => MikroOrmBillOfMaterialsLineRuleRepository
})
@ColumnIndex('UQ_bill_of_materials_line_rule_line_attribute', ['lineId', 'attributeId'], { unique: true })
export class BillOfMaterialsLineRule extends TenantOrganizationBaseEntity implements IBillOfMaterialsLineRule {
	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	attributeId!: ID;

	@ApiProperty({ enum: StructureLineRuleMode })
	@IsOptional()
	@IsEnum(StructureLineRuleMode)
	@MultiORMColumn({ type: 'varchar', length: 12, default: StructureLineRuleMode.SAME_VALUE })
	mode!: StructureLineRuleMode;

	/** The value of the component for each value of the variant made, when the mode maps them. */
	@ApiPropertyOptional({ type: () => Object, additionalProperties: { type: 'string' } })
	@IsOptional()
	@IsObject()
	@JsonColumn<Record<string, string>>({ nullable: true, forceType: 'text' })
	valueMap?: Record<string, string> | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => BillOfMaterialsLine, (line) => line.rules, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	line?: BillOfMaterialsLine;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: BillOfMaterialsLineRule) => it.line)
	@MultiORMColumn({ relationId: true })
	lineId!: ID;
}
