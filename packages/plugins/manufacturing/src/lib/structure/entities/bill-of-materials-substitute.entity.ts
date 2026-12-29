import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, IsUUID } from 'class-validator';
import { DecimalString, IBillOfMaterialsSubstitute, ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { RATE_COLUMN } from '../../manufacturing-columns';
import { BillOfMaterialsLine } from './bill-of-materials-line.entity';
import { MikroOrmBillOfMaterialsSubstituteRepository } from './repository/mikro-orm-bill-of-materials-substitute.repository';

/** An item that may replace the component of one line (`bill_of_materials_substitute`). */
@MultiORMEntity('bill_of_materials_substitute', {
	mikroOrmRepository: () => MikroOrmBillOfMaterialsSubstituteRepository
})
@ColumnIndex('UQ_bill_of_materials_substitute_line_variant', ['lineId', 'variantId'], { unique: true })
export class BillOfMaterialsSubstitute extends TenantOrganizationBaseEntity implements IBillOfMaterialsSubstitute {
	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@ColumnIndex('IDX_bill_of_materials_substitute_variant')
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	/** How much of it replaces one unit of the component. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...RATE_COLUMN, default: 1 })
	ratio!: DecimalString;

	/** The lowest is offered first. */
	@ApiProperty({ type: () => Number })
	@IsOptional()
	@IsInt()
	@MultiORMColumn({ type: 'integer', default: 0 })
	priority!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => BillOfMaterialsLine, (line) => line.substitutes, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	line?: BillOfMaterialsLine;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: BillOfMaterialsSubstitute) => it.line)
	@MultiORMColumn({ relationId: true })
	lineId!: ID;
}
