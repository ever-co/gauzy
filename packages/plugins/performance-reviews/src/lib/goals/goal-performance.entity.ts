import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JoinColumn, RelationId } from 'typeorm';
import { GoalStateEnum, ID, IFocusArea, IGoal, IGoalPerformance } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	Goal,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { FocusArea } from '../setup/focus-area.entity';
import { MikroOrmGoalPerformanceRepository } from './repository/mikro-orm-goal-performance.repository';

/**
 * What a goal carries for performance management (`goal_performance`). The goal itself does not change, and a goal
 * without a row reads as before.
 */
@MultiORMEntity('goal_performance', { mikroOrmRepository: () => MikroOrmGoalPerformanceRepository })
@MultiORMPartialUniqueIndex('UQ_goal_performance_goal', ['goalId'], '"deletedAt" IS NULL', ['goalId', 'deletedKey'])
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_goal_performance_org_cycle_focus_area', ['organizationId', 'reviewCycleId', 'focusAreaId'])
@ColumnIndex('IDX_goal_performance_focus_area', ['focusAreaId'])
export class GoalPerformance extends TenantOrganizationBaseEntity implements IGoalPerformance {
	/** The review cycle the goal counts in. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'uuid', nullable: true })
	reviewCycleId?: ID | null;

	@ApiProperty({ enum: GoalStateEnum, default: GoalStateEnum.NOT_STARTED })
	@MultiORMColumn({ type: 'varchar', length: 16, default: GoalStateEnum.NOT_STARTED })
	state!: GoalStateEnum;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@MultiORMColumn({ type: 'date', nullable: true })
	startDate?: string | null;

	/** The goal is its own ancestor through its alignments. */
	@ApiProperty({ type: () => Boolean, default: false })
	@MultiORMColumn({ type: 'boolean', default: false })
	inAlignmentCycle!: boolean;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => Goal, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	goal?: IGoal;

	@ApiProperty({ type: () => String })
	@RelationId((it: GoalPerformance) => it.goal)
	@MultiORMColumn({ relationId: true })
	goalId!: ID;

	@MultiORMManyToOne(() => FocusArea, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	focusArea?: IFocusArea | null;

	@ApiPropertyOptional({ type: () => String })
	@RelationId((it: GoalPerformance) => it.focusArea)
	@MultiORMColumn({ nullable: true, relationId: true })
	focusAreaId?: ID | null;
}
