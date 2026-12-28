import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ID, ILedgerAccountDesignation } from '@gauzy/contracts';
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
import { LedgerAccount } from './ledger-account.entity';
import { MikroOrmLedgerAccountDesignationRepository } from './repository/mikro-orm-ledger-account-designation.repository';

/**
 * The account that plays a default role in an organization (`ledger_account_designation`), one per role. An account
 * that plays a role cannot be deleted.
 */
@MultiORMEntity('ledger_account_designation', { mikroOrmRepository: () => MikroOrmLedgerAccountDesignationRepository })
@MultiORMPartialUniqueIndex('UQ_ledger_account_designation_role', ['organizationId', 'role'], '"deletedAt" IS NULL', [
	'organizationId',
	'role',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_ledger_account_designation_account', ['accountId'])
export class LedgerAccountDesignation extends TenantOrganizationBaseEntity implements ILedgerAccountDesignation {
	/** A role of the accounting catalogue, or the one of another feature. */
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	role!: string;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	validFrom?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => LedgerAccount, { nullable: false, onDelete: 'RESTRICT' })
	@JoinColumn({ foreignKeyConstraintName: 'FK_ledger_account_designation_account' })
	account?: LedgerAccount;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: LedgerAccountDesignation) => it.account)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	accountId!: ID;
}
