import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { CurrencyCode, DecimalString, IWorkActivityType } from '@gauzy/contracts';
import {
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN } from '../project-costing-columns';
import { MikroOrmWorkActivityTypeRepository } from './repository/mikro-orm-work-activity-type.repository';

/**
 * What kind of work time is spent on, design or travel for example (`work_activity_type`), with the rates its time
 * costs and bills when no rate card says otherwise. It is not the timer's `activity`, which records the applications
 * and sites used.
 */
@MultiORMEntity('work_activity_type', { mikroOrmRepository: () => MikroOrmWorkActivityTypeRepository })
@MultiORMPartialUniqueIndex(
	'UQ_work_activity_type_organization_name',
	['organizationId', 'name'],
	'"deletedAt" IS NULL',
	['organizationId', 'name', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
export class WorkActivityType extends TenantOrganizationBaseEntity implements IWorkActivityType {
	@ApiProperty({ type: () => String, maxLength: 120 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120 })
	name!: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 32 })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	code?: string | null;

	@ApiProperty({ type: () => Boolean })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: true })
	isBillable!: boolean;

	@ApiProperty({ type: () => Boolean })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: true })
	isProductive!: boolean;

	/** Per hour, in `currency`. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	costRate?: DecimalString | null;

	/** Per hour, in `currency`. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	billRate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String, maxLength: 3 })
	@IsOptional()
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	currency?: CurrencyCode | null;

	/** The type of time nothing else decides. */
	@ApiProperty({ type: () => Boolean })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isDefault!: boolean;
}
