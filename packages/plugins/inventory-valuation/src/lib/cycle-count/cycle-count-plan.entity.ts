import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsObject, IsOptional, IsUUID } from 'class-validator';
import { CycleCountClass, ICycleCountPlan, ICycleCountThresholds, ID } from '@gauzy/contracts';
import { ColumnIndex, JsonColumn, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';
import { InstantColumn } from '../shared/valuation-columns';
import { MikroOrmCycleCountPlanRepository } from './repository/mikro-orm-cycle-count-plan.repository';

/** How often the items of a location are counted, by the value class each holds (`cycle_count_plan`). */
@ColumnIndex('IDX_cycle_count_plan_org_warehouse', ['organizationId', 'warehouseId'])
@MultiORMEntity('cycle_count_plan', { mikroOrmRepository: () => MikroOrmCycleCountPlanRepository })
export class CycleCountPlan extends TenantOrganizationBaseEntity implements ICycleCountPlan {
	/** The base entity's column, which a plan always has a value for. */
	declare isActive: boolean;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	warehouseId!: ID;

	/** The cumulative share of consumption value, in percent, up to which items fall in class A, then B. */
	@ApiProperty({ type: () => Object })
	@IsObject()
	@JsonColumn<ICycleCountThresholds>({ forceType: 'text' })
	thresholds!: ICycleCountThresholds;

	/** Days between two counts of an item, per class. */
	@ApiProperty({ type: () => Object })
	@IsObject()
	@JsonColumn<Record<CycleCountClass, number>>({ forceType: 'text' })
	frequencyDays!: Record<CycleCountClass, number>;

	/** The variance, in percent, above which a planned count is counted again, per class. */
	@ApiProperty({ type: () => Object })
	@IsObject()
	@JsonColumn<Record<CycleCountClass, number>>({ forceType: 'text' })
	tolerance!: Record<CycleCountClass, number>;

	/** Whether the expected quantity is hidden from the person who counts. */
	@ApiProperty({ type: () => Boolean, default: true })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: true })
	blind!: boolean;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@InstantColumn({ nullable: true })
	lastRunAt?: Date | null;
}
