import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, ID, IManufacturingOperation } from '@gauzy/contracts';
import {
	DELETED_KEY,
	JsonColumn,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMOneToMany,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN } from '../../manufacturing-columns';
import { ManufacturingOperationStep } from './manufacturing-operation-step.entity';
import { MikroOrmManufacturingOperationRepository } from './repository/mikro-orm-manufacturing-operation.repository';

/** A reusable named operation (`manufacturing_operation`): cutting, painting, assembly. */
@MultiORMEntity('manufacturing_operation', {
	mikroOrmRepository: () => MikroOrmManufacturingOperationRepository
})
@MultiORMPartialUniqueIndex(
	'UQ_manufacturing_operation_organization_code',
	['organizationId', 'code'],
	'"deletedAt" IS NULL',
	['organizationId', 'code', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
export class ManufacturingOperation extends TenantOrganizationBaseEntity implements IManufacturingOperation {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	code!: string;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name!: string;

	/** Where it is usually done: a work center or a group of them, of the shop floor. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	defaultWorkCentreId?: ID | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	defaultWorkCentreGroupId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	/** The short work instructions, as sanitized HTML. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	instructions?: string | null;

	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@IsArray()
	@IsUUID(undefined, { each: true })
	@JsonColumn<ID[]>({ nullable: true, forceType: 'text' })
	instructionFileIds?: ID[] | null;

	/** Rework: planned only when something has to be put right. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isCorrective!: boolean;

	/** The inspection template of quality management its output is checked with. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	inspectionTemplateId?: ID | null;

	/** How many units one operation card covers; none keeps a work order on one card. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	cardBatchSize?: DecimalString | null;

	/** The minutes of its steps together, set by the server. */
	@ApiProperty({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, default: 0 })
	totalMinutes!: DecimalString;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	@MultiORMOneToMany(() => ManufacturingOperationStep, (step) => step.operation)
	steps?: ManufacturingOperationStep[];
}
