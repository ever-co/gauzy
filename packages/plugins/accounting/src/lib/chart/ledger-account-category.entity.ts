import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CashFlowSection, ID, ILedgerAccountCategory, LedgerAccountClass, LedgerMarginTier } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmLedgerAccountCategoryRepository } from './repository/mikro-orm-ledger-account-category.repository';

/** A reporting group of accounts of one class (`ledger_account_category`), which may hold other categories. */
@MultiORMEntity('ledger_account_category', { mikroOrmRepository: () => MikroOrmLedgerAccountCategoryRepository })
@MultiORMPartialUniqueIndex(
	'UQ_ledger_account_category_organization_class_name',
	['organizationId', 'class', 'name'],
	'"deletedAt" IS NULL',
	['organizationId', 'class', 'name', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_ledger_account_category_parent', ['parentId'])
export class LedgerAccountCategory extends TenantOrganizationBaseEntity implements ILedgerAccountCategory {
	@ApiProperty({ type: () => String, maxLength: 120 })
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120 })
	name!: string;

	@ApiProperty({ enum: LedgerAccountClass })
	@IsEnum(LedgerAccountClass)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	class!: LedgerAccountClass;

	/** Its place among the categories beside it. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@MultiORMColumn({ type: 'integer' })
	position!: number;

	/** The margin its accounts count toward on an income statement. */
	@ApiPropertyOptional({ enum: LedgerMarginTier })
	@IsOptional()
	@IsEnum(LedgerMarginTier)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	marginTier?: LedgerMarginTier | null;

	/** The part of a cash flow statement its accounts belong to. */
	@ApiPropertyOptional({ enum: CashFlowSection })
	@IsOptional()
	@IsEnum(CashFlowSection)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	cashFlowSection?: CashFlowSection | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => LedgerAccountCategory, { nullable: true, onDelete: 'RESTRICT' })
	@JoinColumn({ foreignKeyConstraintName: 'FK_ledger_account_category_parent' })
	parent?: LedgerAccountCategory | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: LedgerAccountCategory) => it.parent)
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	parentId?: ID | null;
}
