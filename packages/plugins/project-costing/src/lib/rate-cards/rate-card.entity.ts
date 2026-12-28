import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CurrencyCode, DecimalString, ID, IRateCard } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	Employee,
	EmployeeLevel,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationContact,
	OrganizationProject,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN } from '../project-costing-columns';
import { WorkActivityType } from '../work-activity-types/work-activity-type.entity';
import { MikroOrmRateCardRepository } from './repository/mikro-orm-rate-card.repository';

/**
 * Rates per hour from a day on (`rate_card`), for an employee, a level, an activity type, a project, a client or a mix
 * of them. A card applies until a newer one of the same scope does.
 *
 * A part of the scope left empty matches anyone, so a card is deleted with whatever it names: emptying the part
 * instead would turn the rate of one person into the rate of everyone.
 */
@MultiORMEntity('rate_card', { mikroOrmRepository: () => MikroOrmRateCardRepository })
@MultiORMPartialUniqueIndex(
	'UQ_rate_card_organization_scope_from',
	['organizationId', 'scopeKey', 'effectiveFrom'],
	'"deletedAt" IS NULL',
	['organizationId', 'scopeKey', 'effectiveFrom', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_rate_card_employee_from', ['employeeId', 'effectiveFrom'])
export class RateCard extends TenantOrganizationBaseEntity implements IRateCard {
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	costRate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	billRate?: DecimalString | null;

	/** What the employee is paid per hour; payroll reads it. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	payRate?: DecimalString | null;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	/** The first day the card applies. */
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	effectiveFrom!: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	note?: string | null;

	/** The scope as one text, so that one scope has one card per day; set by the server. */
	@ApiProperty({ type: () => String, maxLength: 200, readOnly: true })
	@MultiORMColumn({ type: 'varchar', length: 200 })
	scopeKey!: string;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => Employee, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	employee?: Employee | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: RateCard) => it.employee)
	@MultiORMColumn({ nullable: true, relationId: true })
	employeeId?: ID | null;

	@MultiORMManyToOne(() => EmployeeLevel, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	employeeLevel?: EmployeeLevel | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: RateCard) => it.employeeLevel)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	employeeLevelId?: ID | null;

	@MultiORMManyToOne(() => WorkActivityType, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	workActivityType?: WorkActivityType | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: RateCard) => it.workActivityType)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	workActivityTypeId?: ID | null;

	@MultiORMManyToOne(() => OrganizationProject, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationProject?: OrganizationProject | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: RateCard) => it.organizationProject)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	organizationProjectId?: ID | null;

	@MultiORMManyToOne(() => OrganizationContact, { nullable: true, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationContact?: OrganizationContact | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: RateCard) => it.organizationContact)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	organizationContactId?: ID | null;
}
