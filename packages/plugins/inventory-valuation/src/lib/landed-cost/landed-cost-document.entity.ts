import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	CurrencyCode,
	DecimalString,
	ID,
	ILandedCostCharge,
	ILandedCostDocument,
	ILandedCostTarget,
	LandedCostStatus
} from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMOneToMany,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AmountColumn, InstantColumn } from '../shared/valuation-columns';
import { LandedCostCharge } from './landed-cost-charge.entity';
import { LandedCostTarget } from './landed-cost-target.entity';
import { MikroOrmLandedCostDocumentRepository } from './repository/mikro-orm-landed-cost-document.repository';

/** Charges spread over the receipt lines they belong to (`landed_cost_document`). */
@ColumnIndex('IDX_landed_cost_document_source', ['sourceDocumentType', 'sourceDocumentId'])
@ColumnIndex(
	'UQ_landed_cost_document_org_number',
	['organizationId', 'number'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'landed_cost_document',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmLandedCostDocumentRepository })
)
export class LandedCostDocument extends TenantOrganizationBaseEntity implements ILandedCostDocument {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	number!: string;

	@ApiProperty({ enum: LandedCostStatus, default: LandedCostStatus.DRAFT })
	@IsEnum(LandedCostStatus)
	@MultiORMColumn({ type: 'varchar', length: 16, default: LandedCostStatus.DRAFT })
	status!: LandedCostStatus;

	/** The business time its layers are dated at. */
	@ApiProperty({ type: () => Date })
	@IsDateString()
	@InstantColumn()
	occurredAt!: Date;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	@ApiProperty({ type: () => String })
	@AmountColumn()
	totalAmount!: DecimalString;

	/** The stock document whose additional costs it carries, when it was created with one. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	sourceDocumentType?: string | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sourceDocumentId?: ID | null;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@InstantColumn({ nullable: true })
	confirmedAt?: Date | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	confirmedByUserId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	note?: string | null;

	@MultiORMOneToMany(() => LandedCostTarget, (it) => it.landedCost)
	targets?: ILandedCostTarget[];

	@MultiORMOneToMany(() => LandedCostCharge, (it) => it.landedCost)
	charges?: ILandedCostCharge[];
}
