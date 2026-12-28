import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import {
	CurrencyCode,
	DecimalString,
	ID,
	ITimeLogCost,
	TimeActivitySource,
	TimeBillSource,
	TimeCostApprovalState,
	TimeCostSource
} from '@gauzy/contracts';
import {
	ColumnIndex,
	Employee,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	OrganizationProject,
	Task,
	TenantOrganizationBaseEntity,
	TimeLog,
	Timesheet
} from '@gauzy/core';
import { AMOUNT_COLUMN, EXCHANGE_RATE_COLUMN, MULTIPLIER_COLUMN } from '../project-costing-columns';
import { RateCard } from '../rate-cards/rate-card.entity';
import { WorkActivityType } from '../work-activity-types/work-activity-type.entity';
import { MikroOrmTimeLogCostRepository } from './repository/mikro-orm-time-log-cost.repository';

/**
 * What a time log cost (`time_log_cost`), one row per log and deleted with it. It holds only what the log does not:
 * the rates a log is billed at stay on the log, and `billRateOverride` is set only where they hold none, or where the
 * organization puts activity rates first.
 */
@MultiORMEntity('time_log_cost', { mikroOrmRepository: () => MikroOrmTimeLogCostRepository })
@ColumnIndex('UQ_time_log_cost_time_log', ['timeLogId'], { unique: true })
@ColumnIndex('IDX_time_log_cost_project_date', ['organizationProjectId', 'logDate'])
@ColumnIndex('IDX_time_log_cost_employee_date', ['employeeId', 'logDate'])
@ColumnIndex('IDX_time_log_cost_timesheet', ['timesheetId'])
@ColumnIndex('IDX_time_log_cost_organization_source', ['organizationId', 'costSource'])
export class TimeLogCost extends TenantOrganizationBaseEntity implements ITimeLogCost {
	/** The day the log started, in the organization's time zone. */
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	logDate!: string;

	@ApiPropertyOptional({ enum: TimeActivitySource })
	@IsOptional()
	@IsEnum(TimeActivitySource)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	activitySource?: TimeActivitySource | null;

	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	seconds!: number;

	/** The seconds to bill, where they differ from the seconds worked. */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', nullable: true })
	billingSeconds?: number | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	billingReason?: string | null;

	/** Per hour, in `costCurrency`. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	costRate!: DecimalString;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	costCurrency!: CurrencyCode;

	/** From `costCurrency` to the organization's currency, on the day of the log. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...EXCHANGE_RATE_COLUMN, default: 1 })
	costRateToOrg!: DecimalString;

	/** In the organization's currency. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	costAmount!: DecimalString;

	@ApiProperty({ enum: TimeCostSource })
	@IsEnum(TimeCostSource)
	@MultiORMColumn({ type: 'varchar', length: 24, default: TimeCostSource.NONE })
	costSource!: TimeCostSource;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	billRateOverride?: DecimalString | null;

	@ApiPropertyOptional({ enum: TimeBillSource })
	@IsOptional()
	@IsEnum(TimeBillSource)
	@MultiORMColumn({ type: 'varchar', length: 24, nullable: true })
	billSource?: TimeBillSource | null;

	/** What approved overtime of the day multiplies the cost by. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...MULTIPLIER_COLUMN, nullable: true })
	overtimeMultiplier?: DecimalString | null;

	@ApiProperty({ enum: TimeCostApprovalState })
	@IsEnum(TimeCostApprovalState)
	@MultiORMColumn({ type: 'varchar', length: 12, default: TimeCostApprovalState.OPEN })
	approvalState!: TimeCostApprovalState;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	recostedAt?: Date | null;

	/** Raised each time the cost changes. */
	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'integer', default: 1 })
	version!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => TimeLog, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	timeLog?: TimeLog;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TimeLogCost) => it.timeLog)
	@MultiORMColumn({ relationId: true })
	timeLogId!: ID;

	@MultiORMManyToOne(() => Employee, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: Employee | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimeLogCost) => it.employee)
	@MultiORMColumn({ nullable: true, relationId: true })
	employeeId?: ID | null;

	@MultiORMManyToOne(() => OrganizationProject, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	organizationProject?: OrganizationProject | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimeLogCost) => it.organizationProject)
	@MultiORMColumn({ nullable: true, relationId: true })
	organizationProjectId?: ID | null;

	@MultiORMManyToOne(() => Task, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	task?: Task | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimeLogCost) => it.task)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	taskId?: ID | null;

	@MultiORMManyToOne(() => Timesheet, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	timesheet?: Timesheet | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimeLogCost) => it.timesheet)
	@MultiORMColumn({ nullable: true, relationId: true })
	timesheetId?: ID | null;

	@MultiORMManyToOne(() => WorkActivityType, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	workActivityType?: WorkActivityType | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimeLogCost) => it.workActivityType)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	workActivityTypeId?: ID | null;

	/** With the card source: the card the cost rate was taken from. */
	@MultiORMManyToOne(() => RateCard, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	rateCard?: RateCard | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TimeLogCost) => it.rateCard)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	rateCardId?: ID | null;
}
