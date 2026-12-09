import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import {
	BusinessDocumentState,
	CurrencyCode,
	DecimalString,
	DocumentActorKind,
	IBusinessDocument,
	ID,
	IDocumentProgress
} from '@gauzy/contracts';
import {
	ColumnDecimalStringTransformerPipe,
	ColumnIndex,
	JsonColumn,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMOneToMany,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmBusinessDocumentRepository } from '../repositories/mikro-orm-business-document.repository';
import { BusinessDocumentLine } from './business-document-line.entity';

/**
 * The engine's entry of one owner document (`business_document`): number, state, version, party, dates, totals and
 * lines, so that links, roll-ups, flow and reports never read another feature's records. The owner keeps its
 * document in its own table; `sourceId` is the owner's id and carries no foreign key.
 */
@MultiORMEntity('business_document', { mikroOrmRepository: () => MikroOrmBusinessDocumentRepository })
@ColumnIndex('UQ_business_document_tenant_type_source', ['tenantId', 'type', 'sourceId'], { unique: true })
@ColumnIndex('UQ_business_document_org_type_number', ['organizationId', 'type', 'number'], {
	unique: true,
	where: '"deletedAt" IS NULL AND "number" IS NOT NULL'
})
@ColumnIndex('IDX_business_document_org_type_state_date', ['organizationId', 'type', 'state', 'documentDate'])
@ColumnIndex('IDX_business_document_org_party_date', ['organizationId', 'partyType', 'partyId', 'documentDate'])
@ColumnIndex('IDX_business_document_root', ['rootId'])
export class BusinessDocument extends TenantOrganizationBaseEntity implements IBusinessDocument {
	/** The registered type, the `<type>` of `document.<type>.<verb>`. */
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	type!: string;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	sourceId!: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	number?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	seriesId?: ID;

	@ApiProperty({ enum: BusinessDocumentState })
	@IsEnum(BusinessDocumentState)
	@MultiORMColumn({ type: 'varchar', length: 12, default: BusinessDocumentState.DRAFT })
	state!: BusinessDocumentState;

	/** The owner's own status, shown beside the shared lifecycle. */
	@ApiPropertyOptional({ type: () => String, maxLength: 32 })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	ownerStatus?: string;

	/** The owner document's version as the engine last read it. */
	@ApiProperty({ type: () => Number, default: 1 })
	@IsInt()
	@Min(1)
	@MultiORMColumn({ type: 'integer', default: 1 })
	version!: number;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	rootId!: ID;

	@ApiProperty({ type: () => Number, default: 0 })
	@IsInt()
	@Min(0)
	@MultiORMColumn({ type: 'integer', default: 0 })
	amendmentNo!: number;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	amendedById?: ID;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	title?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 16 })
	@IsOptional()
	@IsString()
	@MaxLength(16)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	partyType?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	partyId?: ID;

	@ApiProperty({ type: () => String, format: 'date' })
	@IsDateString()
	@MultiORMColumn({ type: 'date' })
	documentDate!: string;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	postingDate?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 3 })
	@IsOptional()
	@IsString()
	@MaxLength(3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	currency?: CurrencyCode;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 10,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 10)
	})
	rate?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	netAmount?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	taxAmount?: DecimalString;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	grandTotal?: DecimalString;

	/** The grand total in the organization's currency. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	orgGrandTotal?: DecimalString;

	/** A document on hold is neither the source of new documents nor recurred until it is released. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isOnHold!: boolean;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	holdReason?: string;

	/** Per roll-up, the share of the document already covered by its confirmed targets. */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<IDocumentProgress>({ nullable: true, forceType: 'text' })
	progress?: IDocumentProgress;

	/** The draft's totals were computed before a configuration it depends on changed. */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isOutOfDate!: boolean;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	confirmedAt?: Date;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	confirmedByUserId?: ID;

	/** Who confirmed: a person, an agent acting through a user, or the platform. */
	@ApiPropertyOptional({ enum: DocumentActorKind })
	@IsOptional()
	@IsEnum(DocumentActorKind)
	@MultiORMColumn({ type: 'varchar', length: 8, nullable: true })
	actorKind?: DocumentActorKind;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	cancelledAt?: Date;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ nullable: true })
	closedAt?: Date;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	/** The document's lines. They go with it. */
	@MultiORMOneToMany(() => BusinessDocumentLine, (it) => it.document, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	lines?: BusinessDocumentLine[];
}
