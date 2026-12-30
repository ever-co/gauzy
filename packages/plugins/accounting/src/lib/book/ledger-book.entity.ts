import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { ILedgerBook } from '@gauzy/contracts';
import {
	DELETED_KEY,
	LIVE_PRIMARY_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmLedgerBookRepository } from './repository/mikro-orm-ledger-book.repository';

/**
 * A parallel basis of reporting of an organization (`ledger_book`). One of its books is the primary one; a journal
 * that names no book is in all of them.
 */
@MultiORMEntity('ledger_book', { mikroOrmRepository: () => MikroOrmLedgerBookRepository })
@MultiORMPartialUniqueIndex('UQ_ledger_book_organization_code', ['organizationId', 'code'], '"deletedAt" IS NULL', [
	'organizationId',
	'code',
	'deletedKey'
])
@MultiORMPartialUniqueIndex(
	'UQ_ledger_book_organization_primary',
	['organizationId'],
	'"isPrimary" = true AND "deletedAt" IS NULL',
	['organizationId', 'isPrimaryKey']
)
@MigrationKeyColumns(DELETED_KEY, LIVE_PRIMARY_KEY)
export class LedgerBook extends TenantOrganizationBaseEntity implements ILedgerBook {
	@ApiProperty({ type: () => String, maxLength: 24 })
	@IsString()
	@MaxLength(24)
	@MultiORMColumn({ type: 'varchar', length: 24 })
	code!: string;

	@ApiProperty({ type: () => String, maxLength: 120 })
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120 })
	name!: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	purpose?: string | null;

	/** The one book every organization has, which is never archived. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isPrimary!: boolean;
}
