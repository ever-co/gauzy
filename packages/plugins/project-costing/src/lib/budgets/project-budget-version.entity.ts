import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { CurrencyCode, DecimalString, ID, IProjectBudgetVersion, ProjectBudgetVersionState } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, HOURS_COLUMN } from '../project-costing-columns';
import { ProjectBudget } from './project-budget.entity';
import { MikroOrmProjectBudgetVersionRepository } from './repository/mikro-orm-project-budget-version.repository';

/**
 * One version of a project's budget (`project_budget_version`), with the totals of its lines. An approved version is
 * never changed again: a change is a new version.
 */
@MultiORMEntity('project_budget_version', { mikroOrmRepository: () => MikroOrmProjectBudgetVersionRepository })
@ColumnIndex('UQ_project_budget_version_budget_version', ['budgetId', 'version'], { unique: true })
export class ProjectBudgetVersion extends TenantOrganizationBaseEntity implements IProjectBudgetVersion {
	/** Its number in the budget, from 1. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer' })
	version!: number;

	@ApiProperty({ enum: ProjectBudgetVersionState })
	@IsEnum(ProjectBudgetVersionState)
	@MultiORMColumn({ type: 'varchar', length: 16, default: ProjectBudgetVersionState.DRAFT })
	state!: ProjectBudgetVersionState;

	/** Why the budget was revised. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	reason?: string | null;

	/** The approval it was sent to, in the module that runs it. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	approvalRef?: string | null;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	submittedAt?: Date | null;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	approvedAt?: Date | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	approvedById?: ID | null;

	/** The lines of every kind but revenue. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	totalCost!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	totalRevenue!: DecimalString;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...HOURS_COLUMN, default: 0 })
	totalHours!: DecimalString;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => ProjectBudget, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	budget?: ProjectBudget;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ProjectBudgetVersion) => it.budget)
	@MultiORMColumn({ relationId: true })
	budgetId!: ID;
}
