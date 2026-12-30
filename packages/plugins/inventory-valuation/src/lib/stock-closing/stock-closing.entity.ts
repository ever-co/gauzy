import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsInt, IsOptional, IsUUID } from 'class-validator';
import { DecimalString, ID, IStockClosing, StockClosingStatus } from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn } from '../shared/valuation-columns';
import { MikroOrmStockClosingRepository } from './repository/mikro-orm-stock-closing.repository';

/** A closed stock period (`stock_closing`); each names the one before it, without a gap or an overlap. */
@ColumnIndex(
	'UQ_stock_closing_org_period_to',
	['organizationId', 'periodTo'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity('stock_closing', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmStockClosingRepository }))
export class StockClosing extends TenantOrganizationBaseEntity implements IStockClosing {
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	periodFrom!: string;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	periodTo!: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	previousClosingId?: ID | null;

	@ApiProperty({ enum: StockClosingStatus, default: StockClosingStatus.PENDING })
	@IsEnum(StockClosingStatus)
	@MultiORMColumn({ type: 'varchar', length: 16, default: StockClosingStatus.PENDING })
	status!: StockClosingStatus;

	/** The operation that takes the snapshot; its start, end and error are read there. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	operationId?: ID | null;

	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@MultiORMColumn({ type: 'int', nullable: true })
	keyCount?: number | null;

	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	totalValue?: DecimalString | null;

	/** Stock value less the ledger's stock accounts at the period end. */
	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	ledgerDifference?: DecimalString | null;
}
