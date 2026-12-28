import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	DecimalString,
	ID,
	IOrganizationProjectModule,
	IProjectBudgetLine,
	IProjectBudgetSpread,
	ProjectBudgetLineKind
} from '@gauzy/contracts';
import {
	ColumnIndex,
	EmployeeLevel,
	ExpenseCategory,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	OrganizationProjectModuleEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, HOURS_COLUMN } from '../project-costing-columns';
import { WorkActivityType } from '../work-activity-types/work-activity-type.entity';
import { ProjectBudgetVersion } from './project-budget-version.entity';
import { MikroOrmProjectBudgetLineRepository } from './repository/mikro-orm-project-budget-line.repository';

/** A line of a budget version (`project_budget_line`): what is planned to be spent or earned, on what. */
@MultiORMEntity('project_budget_line', { mikroOrmRepository: () => MikroOrmProjectBudgetLineRepository })
@ColumnIndex('UQ_project_budget_line_version_line', ['versionId', 'lineKey'], { unique: true })
export class ProjectBudgetLine extends TenantOrganizationBaseEntity implements IProjectBudgetLine {
	/** The same from version to version, so that a revision is compared line by line. */
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	lineKey!: string;

	@ApiProperty({ enum: ProjectBudgetLineKind })
	@IsEnum(ProjectBudgetLineKind)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	kind!: ProjectBudgetLineKind;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...HOURS_COLUMN, nullable: true })
	hours?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	amount?: DecimalString | null;

	/** The line by month; none when it is not spread. */
	@ApiPropertyOptional({ type: () => Object, isArray: true })
	@JsonColumn<IProjectBudgetSpread[]>({ nullable: true, forceType: 'text' })
	spread?: IProjectBudgetSpread[] | null;

	/** The thresholds a notice went out for, in percent, so that each is told once. */
	@ApiPropertyOptional({ type: () => Number, isArray: true })
	@JsonColumn<number[]>({ nullable: true, forceType: 'text' })
	notifiedThresholds?: number[] | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => ProjectBudgetVersion, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	version?: ProjectBudgetVersion;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ProjectBudgetLine) => it.version)
	@MultiORMColumn({ relationId: true })
	versionId!: ID;

	@MultiORMManyToOne(() => WorkActivityType, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	workActivityType?: WorkActivityType | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectBudgetLine) => it.workActivityType)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	workActivityTypeId?: ID | null;

	@MultiORMManyToOne(() => EmployeeLevel, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	employeeLevel?: EmployeeLevel | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectBudgetLine) => it.employeeLevel)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	employeeLevelId?: ID | null;

	@MultiORMManyToOne(() => OrganizationProjectModuleEntity, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	module?: IOrganizationProjectModule | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectBudgetLine) => it.module)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	moduleId?: ID | null;

	@MultiORMManyToOne(() => ExpenseCategory, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	expenseCategory?: ExpenseCategory | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectBudgetLine) => it.expenseCategory)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	expenseCategoryId?: ID | null;
}
