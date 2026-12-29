import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsObject, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { isMySQL } from '@gauzy/config';
import {
	CurrencyCode,
	ID,
	ILedgerAccount,
	LedgerAccountClass,
	LedgerAccountKind,
	LedgerBalanceSide,
	LedgerExpectedSideAction
} from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	JsonColumn,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity,
	VersionedColumn
} from '@gauzy/core';
import { LedgerAccountCategory } from './ledger-account-category.entity';
import { MikroOrmLedgerAccountRepository } from './repository/mikro-orm-ledger-account.repository';

/**
 * An account of an organization's chart (`ledger_account`), in a tree under one of the five class roots.
 *
 * Two accounts that are not deleted never share a code, whatever its case, nor a name under one parent, the class
 * roots included. An account that holds others, or that another one was merged into, cannot be deleted.
 */
@MultiORMEntity('ledger_account', { mikroOrmRepository: () => MikroOrmLedgerAccountRepository })
@MultiORMPartialUniqueIndex(
	'UQ_ledger_account_organization_code',
	['organizationId', 'codeKey'],
	'"deletedAt" IS NULL',
	['organizationId', 'codeKey', 'deletedKey']
)
@MultiORMPartialUniqueIndex(
	'UQ_ledger_account_organization_parent_name',
	['organizationId', 'parentKey', 'name'],
	'"deletedAt" IS NULL',
	['organizationId', 'parentKey', 'name', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_ledger_account_organization_path', ['organizationId', 'path'])
@ColumnIndex('IDX_ledger_account_organization_class_kind', ['organizationId', 'class', 'kind'])
@ColumnIndex('IDX_ledger_account_parent', ['parentId'])
@ColumnIndex('IDX_ledger_account_category', ['categoryId'])
@ColumnIndex('IDX_ledger_account_source_account', ['sourceAccountId'])
@ColumnIndex('IDX_ledger_account_merged_into', ['mergedIntoId'])
export class LedgerAccount extends TenantOrganizationBaseEntity implements ILedgerAccount {
	@ApiPropertyOptional({ type: () => String, maxLength: 32 })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	code?: string | null;

	/** The code in lower case, which the unique rule compares; written with it. */
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	codeKey?: string | null;

	@ApiProperty({ type: () => String, maxLength: 160 })
	@IsString()
	@MaxLength(160)
	@MultiORMColumn({ type: 'varchar', length: 160 })
	name!: string;

	/** The name in other languages, by language code. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@IsObject()
	@JsonColumn<Record<string, string>>({ nullable: true, forceType: 'text' })
	nameTranslations?: Record<string, string> | null;

	@ApiProperty({ enum: LedgerAccountClass })
	@IsEnum(LedgerAccountClass)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	class!: LedgerAccountClass;

	@ApiProperty({ enum: LedgerAccountKind })
	@IsEnum(LedgerAccountKind)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	kind!: LedgerAccountKind;

	/** One of the five class roots, which are never moved, archived or deleted. */
	@ApiProperty({ type: () => Boolean, readOnly: true })
	@MultiORMColumn({ type: 'boolean' })
	isRoot!: boolean;

	/**
	 * The parent's id, or `*` in a class root; written with `parentId`. The unique rule on sibling names compares it,
	 * because no database compares two empty parents as equal.
	 */
	@MultiORMColumn({ type: 'varchar', length: 36 })
	parentKey!: string;

	/** The ids from the class root down to the account, joined by `/`. */
	@ApiProperty({ type: () => String, maxLength: 1024, readOnly: true })
	@MultiORMColumn({ type: 'varchar', length: 1024, ...(isMySQL() ? { charset: 'ascii' } : {}) })
	path!: string;

	@ApiProperty({ type: () => Number, readOnly: true })
	@MultiORMColumn({ type: 'integer' })
	depth!: number;

	/** Its place among the accounts beside it. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@MultiORMColumn({ type: 'integer' })
	position!: number;

	/** The account type of a posting account, a key of the account type catalogue. */
	@ApiPropertyOptional({ type: () => String, maxLength: 48 })
	@IsOptional()
	@IsString()
	@MaxLength(48)
	@MultiORMColumn({ type: 'varchar', length: 48, nullable: true })
	typeKey?: string | null;

	/** Only lines in this currency are accepted. None: every currency. */
	@ApiPropertyOptional({ type: () => String, maxLength: 3 })
	@IsOptional()
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	currency?: CurrencyCode | null;

	/** The side its balance is expected on, with what a posting that turns it meets. */
	@ApiPropertyOptional({ enum: LedgerBalanceSide })
	@IsOptional()
	@IsEnum(LedgerBalanceSide)
	@MultiORMColumn({ type: 'varchar', length: 6, nullable: true })
	expectedSide?: LedgerBalanceSide | null;

	@ApiPropertyOptional({ enum: LedgerExpectedSideAction })
	@IsOptional()
	@IsEnum(LedgerExpectedSideAction)
	@MultiORMColumn({ type: 'varchar', length: 8, nullable: true })
	expectedSideAction?: LedgerExpectedSideAction | null;

	/** Only users who may post to restricted accounts, and system procedures, post to it. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isRestricted!: boolean;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	/** Raised on every save, so that a save made on an older one is told so. */
	@ApiProperty({ type: () => Number })
	@VersionedColumn()
	version!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => LedgerAccount, { nullable: true, onDelete: 'RESTRICT' })
	@JoinColumn({ foreignKeyConstraintName: 'FK_ledger_account_parent' })
	parent?: LedgerAccount | null;

	/** The group that holds it. None: a class root. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: LedgerAccount) => it.parent)
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	parentId?: ID | null;

	@MultiORMManyToOne(() => LedgerAccountCategory, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ foreignKeyConstraintName: 'FK_ledger_account_category' })
	category?: LedgerAccountCategory | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: LedgerAccount) => it.category)
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	categoryId?: ID | null;

	@MultiORMManyToOne(() => LedgerAccount, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ foreignKeyConstraintName: 'FK_ledger_account_source_account' })
	sourceAccount?: LedgerAccount | null;

	/** The account of the followed chart this one was created from. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: LedgerAccount) => it.sourceAccount)
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	sourceAccountId?: ID | null;

	@MultiORMManyToOne(() => LedgerAccount, { nullable: true, onDelete: 'RESTRICT' })
	@JoinColumn({ foreignKeyConstraintName: 'FK_ledger_account_merged_into' })
	mergedInto?: LedgerAccount | null;

	/** The account this one was merged into; its own ledger lines stay as they are. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: LedgerAccount) => it.mergedInto)
	@MultiORMColumn({ type: 'uuid', nullable: true, relationId: true })
	mergedIntoId?: ID | null;
}
