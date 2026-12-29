import { DealOutcome, DecimalString, ID, IDeal, IOrganizationContact, IPipelineStage } from '@gauzy/contracts';
import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsBoolean,
	IsDate,
	IsDateString,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsNumber,
	IsNumberString,
	IsOptional,
	IsString,
	IsUUID,
	Length,
	Max,
	MaxLength,
	Min
} from 'class-validator';
import { OrganizationContact, PipelineStage, TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from './../core/decorators/entity';
import { ColumnDecimalStringTransformerPipe, ColumnNumericTransformerPipe } from '../shared/pipes';
import { MikroOrmDealRepository } from './repository/mikro-orm-deal.repository';

/**
 * A sales opportunity.
 *
 * Its value, owner, dates, outcome and references are written by the CRM only: the existing deal routes neither
 * accept nor change them (see `crm-fields.ts`), and return them with the deal.
 */
@ColumnIndex('IDX_deal_org_pipeline', ['organizationId', 'pipelineId', 'outcome', 'stageId'])
@ColumnIndex('IDX_deal_org_owner', ['organizationId', 'ownerUserId', 'outcome'])
@ColumnIndex('IDX_deal_org_expected_close', ['organizationId', 'expectedCloseDate'])
@ColumnIndex('IDX_deal_org_campaign', ['organizationId', 'campaignId'])
@ColumnIndex('UQ_deal_org_reference', ['organizationId', 'reference'], {
	unique: true,
	where: '"reference" IS NOT NULL'
})
@ColumnIndex('UQ_deal_org_external', ['organizationId', 'externalId'], {
	unique: true,
	where: '"externalId" IS NOT NULL'
})
@MultiORMEntity('deal', { mikroOrmRepository: () => MikroOrmDealRepository })
export class Deal extends TenantOrganizationBaseEntity implements IDeal {
	/**
	 * The title of the deal.
	 */
	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@MultiORMColumn()
	title: string;

	/**
	 * The probability of the deal.
	 */
	@ApiProperty({ type: () => Number })
	@IsInt()
	@Min(0)
	@Max(5)
	@MultiORMColumn()
	probability: number;

	/**
	 * The user responsible for the deal. No constraint: a removed user leaves the deal as it is.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	ownerUserId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	dealTypeId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sourceId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	campaignId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	territoryId?: ID;

	/**
	 * The lead the deal was converted from.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	sourceLeadId?: ID;

	/**
	 * The pipeline of the deal's stage, so that a list of one pipeline reads one table.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	pipelineId?: ID;

	/**
	 * The stage the deal was in when it was lost.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	lostAtStageId?: ID;

	/**
	 * The accepted quotation or estimate.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	wonQuotationId?: ID;

	/**
	 * The value of the deal in its currency, as an exact decimal.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsNumberString()
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	})
	amount?: DecimalString;

	@ApiPropertyOptional({ type: () => String, maxLength: 3 })
	@IsOptional()
	@IsString()
	@Length(3, 3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	currency?: string;

	/**
	 * The probability in percent. `probability` stays the 0–5 rating it is.
	 */
	@ApiPropertyOptional({ type: () => Number, minimum: 0, maximum: 100 })
	@IsOptional()
	@IsNumber()
	@Min(0)
	@Max(100)
	@MultiORMColumn({
		type: 'numeric',
		precision: 5,
		scale: 2,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	probabilityPercent?: number;

	/**
	 * The stage a user set the percentage in: while the deal is in it, the stage's default does not replace it.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	probabilitySetInStageId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	expectedCloseDate?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	nextStepDueAt?: string;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDate()
	@MultiORMColumn({ nullable: true })
	closedAt?: Date;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDate()
	@MultiORMColumn({ nullable: true })
	stageEnteredAt?: Date;

	@ApiPropertyOptional({ type: () => Date })
	@IsOptional()
	@IsDate()
	@MultiORMColumn({ nullable: true })
	lastActivityAt?: Date;

	/**
	 * Whether the deal is open, won or lost.
	 */
	@ApiPropertyOptional({ type: () => String, enum: DealOutcome, default: DealOutcome.OPEN })
	@IsOptional()
	@IsEnum(DealOutcome)
	@MultiORMColumn({ type: 'varchar', length: 8, default: DealOutcome.OPEN })
	outcome?: DealOutcome;

	/**
	 * Whether the amount follows the lines of the deal. Null follows the setting of the organization.
	 */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', nullable: true })
	amountFromLines?: boolean;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	nextStep?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	lostNote?: string;

	/**
	 * The number of the deal in the organization's own series.
	 */
	@ApiPropertyOptional({ type: () => String, maxLength: 64 })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	reference?: string;

	/**
	 * The key of the deal in another system, used as the update key of imports.
	 */
	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255, nullable: true })
	externalId?: string;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/
	/**
	 * The pipeline stage associated with this deal.
	 */
	@MultiORMManyToOne(() => PipelineStage, {
		onDelete: 'CASCADE' // Database cascade action on delete.
	})
	@JoinColumn()
	stage: IPipelineStage;

	/**
	 * The ID for the associated pipeline stage.
	 */
	@ApiProperty({ type: () => String })
	@IsUUID()
	@ColumnIndex()
	@RelationId((it: Deal) => it.stage)
	@MultiORMColumn({ relationId: true })
	stageId: ID;

	/**
	 * The associated client (OrganizationContact) for the deal. A client can have several deals.
	 */
	@MultiORMManyToOne(() => OrganizationContact, {
		nullable: true, // Indicates if relation column value can be nullable or not.
		onDelete: 'CASCADE' // Database cascade action on delete.
	})
	@JoinColumn()
	client?: IOrganizationContact;

	/**
	 * The ID of the associated client (OrganizationContact) for the deal.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@ColumnIndex()
	@RelationId((it: Deal) => it.client)
	@MultiORMColumn({ nullable: true, relationId: true })
	clientId?: ID;
}
