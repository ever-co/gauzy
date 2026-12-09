import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { ChangeSetState, IChangeSet, IChangeSetChanges, IChangeSetDiff, ID, IDocumentEffects } from '@gauzy/contracts';
import {
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentChangeSetRepository } from '../repositories/mikro-orm-business-document-change-set.repository';
import { BusinessDocument } from './business-document.entity';

/**
 * A proposed change to a confirmed document (`business_document_change_set`) with its reason, diff, effects and
 * decision; once applied, the document's next version. Types whose owner keeps its own change records (orders)
 * write no row here.
 *
 * `openKey` holds the document's id while the change set is open and is cleared when it closes: its unique index
 * keeps one open change set per document on every dialect, since no dialect compares two nulls equal.
 */
@MultiORMEntity('business_document_change_set', {
	mikroOrmRepository: () => MikroOrmBusinessDocumentChangeSetRepository
})
@ColumnIndex('UQ_business_document_change_set_open', ['openKey'], { unique: true })
@ColumnIndex('IDX_business_document_change_set_document', ['documentId'])
@ColumnIndex('IDX_business_document_change_set_org_state', ['organizationId', 'state'])
export class BusinessDocumentChangeSet extends TenantOrganizationBaseEntity implements IChangeSet {
	/** The document version the change set was proposed on. */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer' })
	fromVersion!: number;

	/** The version applying it produced. */
	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer', nullable: true })
	toVersion?: number;

	@ApiProperty({ enum: ChangeSetState, default: ChangeSetState.DRAFT })
	@IsEnum(ChangeSetState)
	@MultiORMColumn({ type: 'varchar', length: 10, default: ChangeSetState.DRAFT })
	state!: ChangeSetState;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	openKey?: ID;

	@ApiProperty({ type: () => String })
	@IsString()
	@MultiORMColumn({ type: 'text' })
	reason!: string;

	/** The changed fields and lines. */
	@ApiProperty({ type: () => Object })
	@JsonColumn<IChangeSetChanges>({ forceType: 'text' })
	changes!: IChangeSetChanges;

	/** Fields with their old and new values, lines added, removed and changed, and the totals difference. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<IChangeSetDiff>({ nullable: true, forceType: 'text' })
	diff?: IChangeSetDiff;

	/** The effects difference: journal correction, stock and tax change. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<IDocumentEffects>({ nullable: true, forceType: 'text' })
	effects?: IDocumentEffects;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	approvalRequestId?: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 128 })
	@IsOptional()
	@IsString()
	@MaxLength(128)
	@MultiORMColumn({ type: 'varchar', length: 128, nullable: true })
	externalRef?: string;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	requestedByUserId!: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	decidedByUserId?: ID;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	decidedAt?: Date;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	decisionNote?: string;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	appliedAt?: Date;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	expiresAt?: Date;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The document the change set is for. Cascaded: it goes with its document. */
	@MultiORMManyToOne(() => BusinessDocument, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	document?: BusinessDocument;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: BusinessDocumentChangeSet) => it.document)
	@MultiORMColumn({ relationId: true })
	documentId!: ID;
}
