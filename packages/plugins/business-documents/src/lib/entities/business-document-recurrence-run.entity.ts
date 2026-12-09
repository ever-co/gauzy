import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { DocumentRecurrenceRunOutcome, ID, IDocumentRecurrenceRun } from '@gauzy/contracts';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentRecurrenceRunRepository } from '../repositories/mikro-orm-business-document-recurrence-run.repository';
import { BusinessDocumentRecurrence } from './business-document-recurrence.entity';

/**
 * One dated occurrence of a recurrence and its outcome (`business_document_recurrence_run`). The row is claimed
 * before the occurrence is created, and one row per recurrence and date means an occurrence is created once,
 * however often the schedule runs.
 */
@MultiORMEntity('business_document_recurrence_run', {
	mikroOrmRepository: () => MikroOrmBusinessDocumentRecurrenceRunRepository
})
@ColumnIndex('UQ_business_document_recurrence_run_occurrence', ['recurrenceId', 'occurrenceOn'], { unique: true })
export class BusinessDocumentRecurrenceRun extends TenantOrganizationBaseEntity implements IDocumentRecurrenceRun {
	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	occurrenceOn!: string;

	@ApiProperty({ enum: DocumentRecurrenceRunOutcome })
	@IsEnum(DocumentRecurrenceRunOutcome)
	@MultiORMColumn({ type: 'varchar', length: 10 })
	outcome!: DocumentRecurrenceRunOutcome;

	/** The document the occurrence created. */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	documentId?: ID;

	/** Why the occurrence was skipped, paused or caught up, as a code. */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	reason?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	error?: string;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	attempts!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The recurrence the run belongs to. Cascaded: the run history goes with its recurrence. */
	@MultiORMManyToOne(() => BusinessDocumentRecurrence, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	recurrence?: BusinessDocumentRecurrence;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentRecurrenceRun) => it.recurrence)
	@MultiORMColumn({ relationId: true })
	recurrenceId!: ID;
}
