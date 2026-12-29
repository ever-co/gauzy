import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import {
	ID,
	IStockValuationPolicy,
	StockValuationKeyScope,
	StockValuationMethod,
	StockValuationPolicyScope
} from '@gauzy/contracts';
import {
	ColumnIndex,
	migrationOwnedTable,
	migrationOwnedUniqueIndex,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmStockValuationPolicyRepository } from './repository/mikro-orm-stock-valuation-policy.repository';

/**
 * The valuation rule of an organization, an item group, an item or a location (`stock_valuation_policy`). A member
 * left null inherits from the next wider policy. `subjectKey` repeats the subject's id, or holds the nil UUID for the
 * organization, so that one live policy per subject holds for the organization's too.
 */
@ColumnIndex(
	'UQ_stock_valuation_policy_subject',
	['organizationId', 'scope', 'subjectKey'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@MultiORMEntity(
	'stock_valuation_policy',
	migrationOwnedTable({ mikroOrmRepository: () => MikroOrmStockValuationPolicyRepository })
)
export class StockValuationPolicy extends TenantOrganizationBaseEntity implements IStockValuationPolicy {
	@ApiProperty({ enum: StockValuationPolicyScope })
	@IsEnum(StockValuationPolicyScope)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	scope!: StockValuationPolicyScope;

	@ApiProperty({ type: () => String, maxLength: 36 })
	@IsString()
	@MaxLength(36)
	@MultiORMColumn({ type: 'varchar', length: 36 })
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
	itemGroupId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	warehouseId?: ID | null;

	@ApiPropertyOptional({ enum: StockValuationMethod })
	@IsOptional()
	@IsEnum(StockValuationMethod)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	method?: StockValuationMethod | null;

	@ApiPropertyOptional({ enum: StockValuationKeyScope })
	@IsOptional()
	@IsEnum(StockValuationKeyScope)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	keyScope?: StockValuationKeyScope | null;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', nullable: true })
	allowNegative?: boolean | null;

	/** With lot tracking: whether the item's lots may go below zero. */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', nullable: true })
	allowNegativeLots?: boolean | null;
}
