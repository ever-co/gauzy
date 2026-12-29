import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	CurrencyCode,
	DecimalString,
	ID,
	ILandedCostCharge,
	ILandedCostDocument,
	LandedCostAllocationBasis,
	LandedCostChargeKind
} from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn, RateColumn } from '../shared/valuation-columns';
import { LandedCostDocument } from './landed-cost-document.entity';
import { MikroOrmLandedCostChargeRepository } from './repository/mikro-orm-landed-cost-charge.repository';

/** One charge of a landed cost: freight, duty, insurance, handling (`landed_cost_charge`). */
@ColumnIndex('IDX_landed_cost_charge_document', ['landedCostId'])
@ColumnIndex(
	'UQ_landed_cost_charge_open_bill_line',
	['openBillLineId'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'landed_cost_charge',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmLandedCostChargeRepository })
)
export class LandedCostCharge extends TenantOrganizationBaseEntity implements ILandedCostCharge {
	@MultiORMManyToOne(() => LandedCostDocument, (it) => it.charges, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	landedCost?: ILandedCostDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: LandedCostCharge) => it.landedCost)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	landedCostId!: ID;

	@ApiProperty({ enum: LandedCostChargeKind })
	@IsEnum(LandedCostChargeKind)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	kind!: LandedCostChargeKind;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	description?: string | null;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	amount!: DecimalString;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	/** From the charge's currency to the organization's. */
	@ApiPropertyOptional({ type: () => String })
	@RateColumn({ nullable: true })
	rate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	vendorId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	billId?: ID | null;

	/** The supplier bill line it was taken from. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	billLineId?: ID | null;

	/**
	 * `billLineId` for as long as this charge uses the bill line, and null once its landed cost is cancelled: unique,
	 * so two landed costs never use one line, while a cancelled one still shows the line it had.
	 */
	@MultiORMColumn({ type: 'uuid', nullable: true })
	openBillLineId?: ID | null;

	/** The additional cost of a stock document it came from. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	additionalCostId?: ID | null;

	@ApiProperty({ enum: LandedCostAllocationBasis })
	@IsEnum(LandedCostAllocationBasis)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	basis!: LandedCostAllocationBasis;

	/** False for a charge that is expensed only. */
	@ApiProperty({ type: () => Boolean, default: true })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: true })
	affectsValuation!: boolean;
}
