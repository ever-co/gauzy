import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsUUID } from 'class-validator';
import { IBillOfMaterialsDefault, ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { BillOfMaterials } from './bill-of-materials.entity';
import { MikroOrmBillOfMaterialsDefaultRepository } from './repository/mikro-orm-bill-of-materials-default.repository';

/**
 * The released structure work orders, plans and subcontract services take for a variant (`bill_of_materials_default`).
 *
 * A variant has one row, a deleted one included: a release locks it, so two releases of one variant take turns, and it
 * is moved to another structure rather than deleted and written again.
 */
@MultiORMEntity('bill_of_materials_default', {
	mikroOrmRepository: () => MikroOrmBillOfMaterialsDefaultRepository
})
@ColumnIndex('UQ_bill_of_materials_default_organization_variant', ['organizationId', 'variantId'], { unique: true })
export class BillOfMaterialsDefault extends TenantOrganizationBaseEntity implements IBillOfMaterialsDefault {
	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	effectiveFrom?: string | null;

	/** The user who made it the default; none when an effective date did. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid', readOnly: true })
	@MultiORMColumn({ type: 'uuid', nullable: true })
	setById?: ID | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** A structure that is a default cannot be deleted. */
	@MultiORMManyToOne(() => BillOfMaterials, { nullable: false, onDelete: 'RESTRICT' })
	@JoinColumn()
	billOfMaterials?: BillOfMaterials;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@RelationId((it: BillOfMaterialsDefault) => it.billOfMaterials)
	@ColumnIndex('IDX_bill_of_materials_default_structure')
	@MultiORMColumn({ relationId: true })
	billOfMaterialsId!: ID;
}
