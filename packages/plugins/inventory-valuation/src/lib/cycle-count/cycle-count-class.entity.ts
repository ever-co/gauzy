import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional, IsUUID } from 'class-validator';
import { CycleCountClass, DecimalString, ICycleCountClassAssignment, ICycleCountPlan, ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn, InstantColumn } from '../shared/valuation-columns';
import { CycleCountPlan } from './cycle-count-plan.entity';
import { MikroOrmCycleCountClassAssignmentRepository } from './repository/mikro-orm-cycle-count-class.repository';

/** The value class an item holds in a cycle count plan, and when it is next due (`cycle_count_class`). */
@ColumnIndex(
	'UQ_cycle_count_class_plan_variant',
	['planId', 'variantId'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'cycle_count_class',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmCycleCountClassAssignmentRepository })
)
export class CycleCountClassAssignment extends TenantOrganizationBaseEntity implements ICycleCountClassAssignment {
	@MultiORMManyToOne(() => CycleCountPlan, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	plan?: ICycleCountPlan;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: CycleCountClassAssignment) => it.plan)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	planId!: ID;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	variantId!: ID;

	@ApiProperty({ enum: CycleCountClass })
	@IsEnum(CycleCountClass)
	@MultiORMColumn({ type: 'varchar', length: 1 })
	class!: CycleCountClass;

	/** The value consumed over the twelve months the class was computed from. */
	@ApiProperty({ type: () => String })
	@AmountColumn()
	consumptionValue!: DecimalString;

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	computedAt!: Date;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	nextCountDue?: string | null;
}
