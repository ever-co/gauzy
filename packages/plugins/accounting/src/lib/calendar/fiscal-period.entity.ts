import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsInt, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { ID, IFiscalPeriod } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { FiscalYear } from './fiscal-year.entity';
import { MikroOrmFiscalPeriodRepository } from './repository/mikro-orm-fiscal-period.repository';

/** A period of a fiscal year (`fiscal_period`); it is deleted with its year. */
@MultiORMEntity('fiscal_period', { mikroOrmRepository: () => MikroOrmFiscalPeriodRepository })
@ColumnIndex('UQ_fiscal_period_year_number', ['fiscalYearId', 'number'], { unique: true })
@ColumnIndex('IDX_fiscal_period_organization_dates', ['organizationId', 'startDate', 'endDate'])
export class FiscalPeriod extends TenantOrganizationBaseEntity implements IFiscalPeriod {
	/** Its place in the year, from 1. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer' })
	number!: number;

	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	name!: string;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	startDate!: string;

	/** The last day of the period, which is part of it. */
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	endDate!: string;

	/** An extra period on the last day of the year, for closing entries. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isAdjustment!: boolean;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => FiscalYear, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn({ foreignKeyConstraintName: 'FK_fiscal_period_year' })
	fiscalYear?: FiscalYear;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: FiscalPeriod) => it.fiscalYear)
	@MultiORMColumn({ type: 'uuid', relationId: true })
	fiscalYearId!: ID;
}
