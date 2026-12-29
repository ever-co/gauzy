import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DecimalString, ID, IStructureExplosionRow } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	SkipExport,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, ASCII_COLUMN, RATE_COLUMN } from '../../manufacturing-columns';
import { BillOfMaterials } from './bill-of-materials.entity';
import { MikroOrmBillOfMaterialsExplosionRepository } from './repository/mikro-orm-bill-of-materials-explosion.repository';

/**
 * A row of the flat list of a structure's components, rolled up through every level (`bill_of_materials_explosion`).
 * The server computes the rows from the lines, so that where an item is used at any level is read from an index.
 *
 * They stay out of the tenant export: an import gives the lines new ids, and the path and the source of an imported row
 * would still name the old ones. They are computed again from the imported lines.
 */
@SkipExport()
@MultiORMEntity('bill_of_materials_explosion', {
	mikroOrmRepository: () => MikroOrmBillOfMaterialsExplosionRepository
})
@ColumnIndex('UQ_bill_of_materials_explosion_structure_path', ['billOfMaterialsId', 'path'], { unique: true })
@ColumnIndex('IDX_bill_of_materials_explosion_organization_variant', ['organizationId', 'variantId'])
export class BillOfMaterialsExplosion extends TenantOrganizationBaseEntity implements IStructureExplosionRow {
	/** The component lines from the structure down to this row, in ASCII only. */
	@ApiProperty({ type: () => String, maxLength: 1024 })
	@MultiORMColumn({ type: 'varchar', length: 1024, ...ASCII_COLUMN })
	path!: string;

	/** From 1 for the structure's own lines. */
	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'integer' })
	level!: number;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	/** The line it was computed from; it may be gone until the row is computed again. */
	@ApiProperty({ type: () => String, format: 'uuid' })
	@MultiORMColumn({ type: 'uuid' })
	sourceLineId!: ID;

	/** The structure that line belongs to. */
	@ApiProperty({ type: () => String, format: 'uuid' })
	@ColumnIndex('IDX_bill_of_materials_explosion_from_structure')
	@MultiORMColumn({ type: 'uuid' })
	fromStructureId!: ID;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN })
	quantityPerUnit!: DecimalString;

	/** For the structure's yielded quantity. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN })
	quantity!: DecimalString;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@MultiORMColumn({ type: 'uuid', nullable: true })
	unitId?: ID | null;

	@ApiProperty({ type: () => Boolean })
	@MultiORMColumn({ type: 'boolean', default: false })
	keepAsStocked!: boolean;

	/** Merged in from a phantom. */
	@ApiProperty({ type: () => Boolean })
	@MultiORMColumn({ type: 'boolean', default: false })
	viaPhantom!: boolean;

	/** Nothing below it is exploded. */
	@ApiProperty({ type: () => Boolean })
	@MultiORMColumn({ type: 'boolean', default: false })
	isLeaf!: boolean;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...RATE_COLUMN, nullable: true })
	rate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	amount?: DecimalString | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => BillOfMaterials, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	billOfMaterials?: BillOfMaterials;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@RelationId((it: BillOfMaterialsExplosion) => it.billOfMaterials)
	@MultiORMColumn({ relationId: true })
	billOfMaterialsId!: ID;
}
