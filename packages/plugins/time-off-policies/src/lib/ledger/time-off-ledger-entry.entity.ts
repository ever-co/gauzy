import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	ActorTypeEnum,
	ID,
	ITimeOffBalance,
	ITimeOffDerivation,
	ITimeOffLedgerEntry,
	LedgerEntryKindEnum
} from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	SkipExport,
	TenantOrganizationBaseEntity,
	TimeOffBalance
} from '@gauzy/core';
import { QUANTITY_COLUMN } from '../quantity-column';
import { MikroOrmTimeOffLedgerEntryRepository } from './repository/mikro-orm-time-off-ledger-entry.repository';

/**
 * One movement of a time-off balance (`time_off_ledger_entry`). Entries are only added: a correction is a new entry
 * that names the one it reverses, and a balance equals the sum of its entries.
 *
 * Left out of the tenant archive, as its balance is: an import could not name the balance of an entry, which every
 * entry needs, and would stop at the first one.
 */
@SkipExport()
@MultiORMEntity('time_off_ledger_entry', { mikroOrmRepository: () => MikroOrmTimeOffLedgerEntryRepository })
@ColumnIndex('UQ_time_off_ledger_entry_tenant_key', ['tenantId', 'idempotencyKey'], { unique: true })
@ColumnIndex('IDX_time_off_ledger_entry_balance_date', ['balanceId', 'effectiveDate'])
@ColumnIndex('IDX_time_off_ledger_entry_org_kind_date', ['organizationId', 'kind', 'effectiveDate'])
export class TimeOffLedgerEntry extends TenantOrganizationBaseEntity implements ITimeOffLedgerEntry {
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

	@ApiProperty({ enum: LedgerEntryKindEnum })
	@IsEnum(LedgerEntryKindEnum)
	@MultiORMColumn({ type: 'varchar', length: 24 })
	kind!: LedgerEntryKindEnum;

	/** Positive when the balance grows, negative when it shrinks. */
	@ApiProperty({ type: () => Number })
	@IsNumber()
	@MultiORMColumn({ ...QUANTITY_COLUMN })
	amount!: number;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	effectiveDate!: string;

	/** The kind of record the movement comes from. */
	@ApiPropertyOptional({ type: () => String, maxLength: 32 })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	sourceType?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sourceId?: ID | null;

	/** How the amount came about, line by line. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn({ nullable: true })
	derivation?: ITimeOffDerivation | null;

	/** The entry this one takes back, of the same balance. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	reversalOfId?: ID | null;

	@ApiProperty({ enum: ActorTypeEnum })
	@IsEnum(ActorTypeEnum)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	actorType!: ActorTypeEnum;

	/** The user or the agent employee; none for a scheduled pass. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	actorId?: ID | null;

	/** Writes the movement once, however often it is asked for. */
	@ApiProperty({ type: () => String, maxLength: 160 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(160)
	@MultiORMColumn({ type: 'varchar', length: 160 })
	idempotencyKey!: string;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** Cascaded: the ledger goes with its balance. */
	@MultiORMManyToOne(() => TimeOffBalance, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	balance?: ITimeOffBalance;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TimeOffLedgerEntry) => it.balance)
	@MultiORMColumn({ relationId: true })
	balanceId!: ID;
}
