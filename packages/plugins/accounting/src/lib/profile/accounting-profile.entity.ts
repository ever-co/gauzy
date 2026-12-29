import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { AccountingProfileState, CurrencyCode, IAccountingProfile, IAccountingSetupState, ID } from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity,
	VersionedColumn
} from '@gauzy/core';
import { MikroOrmAccountingProfileRepository } from './repository/mikro-orm-accounting-profile.repository';

/**
 * Where an organization stands with its books (`accounting_profile`), one row per organization and none until the
 * setup starts. The organization record keeps its own currency and fiscal dates.
 */
@MultiORMEntity('accounting_profile', { mikroOrmRepository: () => MikroOrmAccountingProfileRepository })
@ColumnIndex('UQ_accounting_profile_organization', ['tenantId', 'organizationId'], { unique: true })
export class AccountingProfile extends TenantOrganizationBaseEntity implements IAccountingProfile {
	@ApiProperty({ enum: AccountingProfileState })
	@IsEnum(AccountingProfileState)
	@MultiORMColumn({ type: 'varchar', length: 16, default: AccountingProfileState.NOT_STARTED })
	state!: AccountingProfileState;

	/** The first date documents are posted from. */
	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	goLiveDate?: string | null;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ type: Date, nullable: true })
	wentLiveAt?: Date | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	wentLiveByUserId?: ID | null;

	/** The template the chart came from, with the version that was applied. */
	@ApiPropertyOptional({ type: () => String, maxLength: 96 })
	@IsOptional()
	@IsString()
	@MaxLength(96)
	@MultiORMColumn({ type: 'varchar', length: 96, nullable: true })
	chartTemplateKey?: string | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 24 })
	@IsOptional()
	@IsString()
	@MaxLength(24)
	@MultiORMColumn({ type: 'varchar', length: 24, nullable: true })
	chartTemplateVersion?: string | null;

	/** The organization whose chart this one follows. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	followsChartOfId?: ID | null;

	/** The organization whose fiscal calendar this one follows. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	followsCalendarOfId?: ID | null;

	/** The currency the books are kept in, taken from the organization's at setup. */
	@ApiPropertyOptional({ type: () => String, maxLength: 3 })
	@IsOptional()
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	ledgerCurrency?: CurrencyCode | null;

	/** What the setup has done so far, so that it resumes where it stopped. */
	@ApiProperty({ type: () => Object })
	@JsonColumn<IAccountingSetupState>({ forceType: 'text' })
	setupState!: IAccountingSetupState;

	/** Raised on every save, so that a save made on an older one is told so. */
	@ApiProperty({ type: () => Number })
	@VersionedColumn()
	version!: number;
}
