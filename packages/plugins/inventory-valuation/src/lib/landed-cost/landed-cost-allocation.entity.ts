import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { DecimalString, ID, ILandedCostAllocation, ILandedCostCharge, ILandedCostTarget } from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn } from '../shared/valuation-columns';
import { LandedCostCharge } from './landed-cost-charge.entity';
import { LandedCostTarget } from './landed-cost-target.entity';
import { MikroOrmLandedCostAllocationRepository } from './repository/mikro-orm-landed-cost-allocation.repository';

/**
 * The share of one charge a target line takes (`landed_cost_allocation`). Its migration owns the MySQL table, as it
 * owns the charge's: a synchronized table cannot refer to one that synchronization leaves out.
 */
@ColumnIndex('IDX_landed_cost_allocation_charge', ['chargeId'])
@ColumnIndex('IDX_landed_cost_allocation_target', ['targetId'])
@MultiORMEntity(
	'landed_cost_allocation',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmLandedCostAllocationRepository })
)
export class LandedCostAllocation extends TenantOrganizationBaseEntity implements ILandedCostAllocation {
	@MultiORMManyToOne(() => LandedCostCharge, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	charge?: ILandedCostCharge;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: LandedCostAllocation) => it.charge)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	chargeId!: ID;

	@MultiORMManyToOne(() => LandedCostTarget, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	target?: ILandedCostTarget;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: LandedCostAllocation) => it.target)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	targetId!: ID;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	amount!: DecimalString;

	/** The valuation layer it wrote; null while the landed cost is a draft. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	layerId?: ID | null;
}
