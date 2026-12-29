import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsUUID } from 'class-validator';
import { DecimalString, ID, ILandedCostDocument, ILandedCostTarget, LandedCostTargetType } from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn } from '../shared/valuation-columns';
import { LandedCostDocument } from './landed-cost-document.entity';
import { MikroOrmLandedCostTargetRepository } from './repository/mikro-orm-landed-cost-target.repository';

/**
 * A stock line a landed cost lifts (`landed_cost_target`), with the quantity, value, weight and volume its share of a
 * charge is measured by. Its migration owns the MySQL table, as it owns the document's: a synchronized table cannot
 * refer to one that synchronization leaves out.
 */
@ColumnIndex('IDX_landed_cost_target_document', ['landedCostId'])
@ColumnIndex('IDX_landed_cost_target_line', ['targetType', 'targetLineId'])
@MultiORMEntity(
	'landed_cost_target',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmLandedCostTargetRepository })
)
export class LandedCostTarget extends TenantOrganizationBaseEntity implements ILandedCostTarget {
	@MultiORMManyToOne(() => LandedCostDocument, (it) => it.targets, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	landedCost?: ILandedCostDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: LandedCostTarget) => it.landedCost)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	landedCostId!: ID;

	@ApiProperty({ enum: LandedCostTargetType })
	@IsEnum(LandedCostTargetType)
	@MultiORMColumn({ type: 'varchar', length: 32 })
	targetType!: LandedCostTargetType;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	targetLineId!: ID;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	quantity!: DecimalString;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	value!: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	weight?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	volume?: DecimalString | null;

	/** The share a person gave the line, for a charge spread by hand. */
	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	manualShare?: DecimalString | null;
}
