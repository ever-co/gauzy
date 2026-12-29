import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsEnum, IsString, MaxLength } from 'class-validator';
import { FiscalPeriodPattern, FiscalYearState, IFiscalYear } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity,
	VersionedColumn
} from '@gauzy/core';
import { MikroOrmFiscalYearRepository } from './repository/mikro-orm-fiscal-year.repository';

/** A fiscal year of an organization (`fiscal_year`), from its first day to its last. */
@MultiORMEntity('fiscal_year', { mikroOrmRepository: () => MikroOrmFiscalYearRepository })
@MultiORMPartialUniqueIndex(
	'UQ_fiscal_year_organization_start',
	['organizationId', 'startDate'],
	'"deletedAt" IS NULL',
	['organizationId', 'startDate', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_fiscal_year_organization_state_end', ['organizationId', 'state', 'endDate'])
export class FiscalYear extends TenantOrganizationBaseEntity implements IFiscalYear {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	name!: string;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	startDate!: string;

	/** The last day of the year, which is part of it. */
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	endDate!: string;

	/** Of another length than twelve months, which has to be asked for. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isIrregular!: boolean;

	/** How the year is divided into periods. */
	@ApiProperty({ enum: FiscalPeriodPattern })
	@IsEnum(FiscalPeriodPattern)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	pattern!: FiscalPeriodPattern;

	@ApiProperty({ enum: FiscalYearState })
	@IsEnum(FiscalYearState)
	@MultiORMColumn({ type: 'varchar', length: 8 })
	state!: FiscalYearState;

	/** Raised on every save, so that a save made on an older one is told so. */
	@ApiProperty({ type: () => Number })
	@VersionedColumn()
	version!: number;
}
