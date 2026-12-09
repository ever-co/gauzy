import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsDateString,
	IsEnum,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min,
	NotEquals
} from 'class-validator';
import {
	DocumentCreationMode,
	DocumentRecurrenceState,
	ID,
	IDocumentRecurrence,
	RECURRENCE_LAST_DAY_OF_MONTH,
	RecurrenceCatchUp,
	RecurrenceFrequency,
	RecurrenceHolidayPolicy
} from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentRecurrenceRepository } from '../repositories/mikro-orm-business-document-recurrence.repository';
import { BusinessDocument } from './business-document.entity';

/**
 * A document repeated on the core recurrence rules (`business_document_recurrence`): the rule, the skip, holiday
 * and catch-up policies, what each occurrence creates, and the owner whose permissions every run reads again. The
 * weekday and month of an occurrence come from `startOn`.
 */
@MultiORMEntity('business_document_recurrence', {
	mikroOrmRepository: () => MikroOrmBusinessDocumentRecurrenceRepository
})
@ColumnIndex('IDX_business_document_recurrence_state_next', ['state', 'nextOn'])
@ColumnIndex('IDX_business_document_recurrence_org_type', ['organizationId', 'documentType'])
@ColumnIndex('IDX_business_document_recurrence_origin', ['originDocumentId'])
export class BusinessDocumentRecurrence extends TenantOrganizationBaseEntity implements IDocumentRecurrence {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	documentType!: string;

	@ApiProperty({ enum: RecurrenceFrequency })
	@IsEnum(RecurrenceFrequency)
	@MultiORMColumn({ type: 'varchar', length: 12 })
	frequency!: RecurrenceFrequency;

	@ApiPropertyOptional({ type: () => Number, default: 1 })
	@IsOptional()
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer', default: 1 })
	interval?: number;

	/** 1 to 31, or `RECURRENCE_LAST_DAY_OF_MONTH` for the last day; left out, the day of `startOn` is kept. */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@Min(RECURRENCE_LAST_DAY_OF_MONTH)
	@Max(31)
	@NotEquals(0)
	@MultiORMColumn({ type: 'integer', nullable: true })
	dayOfMonth?: number | null;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	startOn!: string;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	endOn?: string | null;

	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer', nullable: true })
	maxOccurrences?: number | null;

	/** The organization's time zone the day keys are read in. */
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	timeZone!: string;

	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@JsonColumn<string[]>({ nullable: true, forceType: 'text' })
	skipDates?: string[];

	@ApiProperty({ enum: RecurrenceHolidayPolicy, default: RecurrenceHolidayPolicy.NONE })
	@IsEnum(RecurrenceHolidayPolicy)
	@MultiORMColumn({ type: 'varchar', length: 16, default: RecurrenceHolidayPolicy.NONE })
	holidayPolicy!: RecurrenceHolidayPolicy;

	/** The dates missed while the platform was down or the recurrence paused: by default only the latest is created. */
	@ApiProperty({ enum: RecurrenceCatchUp, default: RecurrenceCatchUp.LATEST })
	@IsEnum(RecurrenceCatchUp)
	@MultiORMColumn({ type: 'varchar', length: 8, default: RecurrenceCatchUp.LATEST })
	catchUp!: RecurrenceCatchUp;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	occurrenceCount!: number;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	nextOn?: string;

	@ApiProperty({ enum: DocumentCreationMode, default: DocumentCreationMode.DRAFT })
	@IsEnum(DocumentCreationMode)
	@MultiORMColumn({ type: 'varchar', length: 12, default: DocumentCreationMode.DRAFT })
	mode!: DocumentCreationMode;

	@ApiProperty({ enum: DocumentRecurrenceState, default: DocumentRecurrenceState.ACTIVE })
	@IsEnum(DocumentRecurrenceState)
	@MultiORMColumn({ type: 'varchar', length: 8, default: DocumentRecurrenceState.ACTIVE })
	state!: DocumentRecurrenceState;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	pausedUntil?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	pauseReason?: string;

	/** The recurrence runs with this user's permissions, read again on every run. */
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	ownerUserId!: ID;

	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@JsonColumn<ID[]>({ nullable: true, forceType: 'text' })
	notifyUserIds?: ID[];

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	lastRunAt?: Date;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	failureCount!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The document each occurrence is copied from. Restricted: it cannot be deleted while it recurs. */
	@MultiORMManyToOne(() => BusinessDocument, {
		nullable: false,
		onDelete: 'RESTRICT'
	})
	@JoinColumn()
	originDocument?: BusinessDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentRecurrence) => it.originDocument)
	@MultiORMColumn({ relationId: true })
	originDocumentId!: ID;
}
