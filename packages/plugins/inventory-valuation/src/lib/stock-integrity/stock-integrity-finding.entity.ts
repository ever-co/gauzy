import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsObject, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	DecimalString,
	ID,
	IStockCorrectionProposal,
	IStockIntegrityFinding,
	StockIntegrityFindingStatus,
	StockIntegrityResolverType,
	StockIntegritySeverity
} from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn, InstantColumn } from '../shared/valuation-columns';
import { MikroOrmStockIntegrityFindingRepository } from './repository/mikro-orm-stock-integrity-finding.repository';

/**
 * A disagreement between quantities, layers and the ledger that a check found (`stock_integrity_finding`). One open
 * finding per check and subject: a later pass that sees it again updates it, and a new one opens only after it was
 * resolved or accepted.
 */
@ColumnIndex('IDX_stock_integrity_finding_org_status', ['organizationId', 'status'])
@ColumnIndex(
	'UQ_stock_integrity_finding_open',
	['organizationId', 'check', 'subjectKey'],
	migrationOwnedUniqueIndex(`"status" = 'OPEN' AND "deletedAt" IS NULL`)
)
@MultiORMEntity(
	'stock_integrity_finding',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmStockIntegrityFindingRepository })
)
export class StockIntegrityFinding extends TenantOrganizationBaseEntity implements IStockIntegrityFinding {
	/** A `StockIntegrityCheck`, or the code of a check another feature contributes. */
	@ApiProperty({ type: () => String, maxLength: 48 })
	@IsString()
	@MaxLength(48)
	@MultiORMColumn({ type: 'varchar', length: 48 })
	check!: string;

	@ApiProperty({ enum: StockIntegritySeverity })
	@IsEnum(StockIntegritySeverity)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	severity!: StockIntegritySeverity;

	/** What the finding is about. */
	@ApiProperty({ type: () => String, maxLength: 160 })
	@IsString()
	@MaxLength(160)
	@MultiORMColumn({ type: 'varchar', length: 160 })
	subjectKey!: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	variantId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	warehouseId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	lotId?: ID | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	documentType?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	documentId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	expected?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	actual?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@AmountColumn({ nullable: true })
	difference?: DecimalString | null;

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	firstSeenAt!: Date;

	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	lastSeenAt!: Date;

	@ApiProperty({ enum: StockIntegrityFindingStatus, default: StockIntegrityFindingStatus.OPEN })
	@IsEnum(StockIntegrityFindingStatus)
	@MultiORMColumn({ type: 'varchar', length: 16, default: StockIntegrityFindingStatus.OPEN })
	status!: StockIntegrityFindingStatus;

	/** The scheduled pass that last saw it. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	jobExecutionId?: ID | null;

	/** The run on demand that last saw it. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	operationId?: ID | null;

	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@IsObject()
	@JsonColumn<IStockCorrectionProposal>({ forceType: 'text', nullable: true })
	proposal?: IStockCorrectionProposal | null;

	/** The agent run that made the proposal. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	aiRunId?: ID | null;

	@ApiPropertyOptional({ enum: StockIntegrityResolverType })
	@IsOptional()
	@IsEnum(StockIntegrityResolverType)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	resolvedByType?: StockIntegrityResolverType | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	resolvedById?: ID | null;
}
