import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsNumber, IsOptional, IsString, IsUUID, Min } from 'class-validator';
import {
	ID,
	ITimeOffAccrualLine,
	ITimeOffBalance,
	TimeOffAccrualLineSourceEnum,
	TimeOffAccrualLineStatusEnum
} from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	SkipExport,
	TenantOrganizationBaseEntity,
	TimeOffBalance
} from '@gauzy/core';
import { QUANTITY_COLUMN } from '../quantity-column';
import { MikroOrmTimeOffAccrualLineRepository } from './repository/mikro-orm-time-off-accrual-line.repository';

/**
 * One accrual of a balance, planned or granted (`time_off_accrual_line`). A balance has one line per accrual period, so
 * a pass that runs again finds it and grants nothing twice.
 *
 * Left out of the tenant archive with its balance, as the ledger entries are.
 */
@SkipExport()
@MultiORMEntity('time_off_accrual_line', { mikroOrmRepository: () => MikroOrmTimeOffAccrualLineRepository })
@ColumnIndex('UQ_time_off_accrual_line_balance_period', ['balanceId', 'periodFrom'], { unique: true })
@ColumnIndex('IDX_time_off_accrual_line_org_status_due', ['organizationId', 'status', 'dueDate'])
export class TimeOffAccrualLine extends TenantOrganizationBaseEntity implements ITimeOffAccrualLine {
	/** The employee of the balance. */
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	employeeId!: ID;

	/** The policy of the balance. */
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	policyId!: ID;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	periodFrom!: string;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	periodTo!: string;

	/** The day the accrual is granted on. */
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	dueDate!: string;

	@ApiProperty({ type: () => Number, minimum: 0 })
	@IsNumber()
	@Min(0)
	@MultiORMColumn({ ...QUANTITY_COLUMN })
	amount!: number;

	@ApiProperty({ enum: TimeOffAccrualLineStatusEnum })
	@IsEnum(TimeOffAccrualLineStatusEnum)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	status!: TimeOffAccrualLineStatusEnum;

	@ApiProperty({ enum: TimeOffAccrualLineSourceEnum })
	@IsEnum(TimeOffAccrualLineSourceEnum)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	source!: TimeOffAccrualLineSourceEnum;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	failureReason?: string | null;

	/** The ledger entry that granted it. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	ledgerEntryId?: ID | null;

	/** The scheduled pass that granted or failed it. Its record may be cleaned up before the line is. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	jobExecutionId?: ID | null;

	/** The run on demand that granted or failed it. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	operationId?: ID | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** Cascaded: the schedule goes with its balance. */
	@MultiORMManyToOne(() => TimeOffBalance, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	balance?: ITimeOffBalance;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TimeOffAccrualLine) => it.balance)
	@MultiORMColumn({ relationId: true })
	balanceId!: ID;
}
