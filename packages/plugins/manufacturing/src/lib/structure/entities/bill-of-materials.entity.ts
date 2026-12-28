import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsBoolean,
	IsDateString,
	IsEnum,
	IsISO4217CurrencyCode,
	IsNotEmpty,
	IsOptional,
	IsString,
	IsUUID,
	MaxLength
} from 'class-validator';
import {
	BillOfMaterialsStatus,
	CurrencyCode,
	DecimalString,
	IBillOfMaterials,
	ID,
	IStructureCostFacts,
	StructureConsumptionBasis,
	StructureIssueMode,
	StructureRateBasis
} from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	ExportRedacted,
	JsonColumn,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMOneToMany,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { AMOUNT_COLUMN, PERCENT_COLUMN, RATE_COLUMN } from '../../manufacturing-columns';
import { BillOfMaterialsLine } from './bill-of-materials-line.entity';
import { BillOfMaterialsOperation } from './bill-of-materials-operation.entity';
import { BillOfMaterialsOutput } from './bill-of-materials-output.entity';
import { MikroOrmBillOfMaterialsRepository } from './repository/mikro-orm-bill-of-materials.repository';
import { Routing } from './routing.entity';

/**
 * What one item variant is made of, for a yielded quantity, in one version (`bill_of_materials`). Only a draft is
 * edited; a released one changes through a new version.
 *
 * `version` numbers the versions of the variant's structure. `lockVersion` is the version of the record, which a writer
 * states to be sure nobody wrote it meanwhile.
 */
@MultiORMEntity('bill_of_materials', { mikroOrmRepository: () => MikroOrmBillOfMaterialsRepository })
@MultiORMPartialUniqueIndex(
	'UQ_bill_of_materials_organization_number',
	['organizationId', 'number'],
	'"deletedAt" IS NULL',
	['organizationId', 'number', 'deletedKey']
)
@MultiORMPartialUniqueIndex(
	'UQ_bill_of_materials_organization_variant_version',
	['organizationId', 'variantId', 'version'],
	'"deletedAt" IS NULL',
	['organizationId', 'variantId', 'version', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_bill_of_materials_organization_variant_status_from', [
	'organizationId',
	'variantId',
	'status',
	'effectiveFrom'
])
export class BillOfMaterials extends TenantOrganizationBaseEntity implements IBillOfMaterials {
	@ApiProperty({ type: () => String, maxLength: 64 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64 })
	number!: string;

	@ApiProperty({ type: () => String, format: 'uuid' })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	productId!: ID;

	/** The variant it makes; none on a template, which stands for every variant of the item. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	variantId?: ID | null;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isTemplate!: boolean;

	/** The version of the variant's structure, from 1; set by the server. */
	@ApiProperty({ type: () => Number, readOnly: true })
	@MultiORMColumn({ type: 'integer', default: 1 })
	version!: number;

	@ApiProperty({ enum: BillOfMaterialsStatus, readOnly: true })
	@MultiORMColumn({ type: 'varchar', length: 12, default: BillOfMaterialsStatus.DRAFT })
	status!: BillOfMaterialsStatus;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	effectiveFrom?: string | null;

	@ApiPropertyOptional({ type: () => String, format: 'date' })
	@IsOptional()
	@IsDateString()
	@MultiORMColumn({ type: 'date', nullable: true })
	effectiveUntil?: string | null;

	/** What it yields. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN })
	quantity!: DecimalString;

	/** The unit of the yielded quantity; none means the item's stock unit. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	unitId?: ID | null;

	/** What it yields in the item's stock unit, set by the server. */
	@ApiProperty({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN })
	stockQuantity!: DecimalString;

	@ApiProperty({ type: () => String, maxLength: 3 })
	@IsISO4217CurrencyCode()
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency!: CurrencyCode;

	@ApiProperty({ enum: StructureRateBasis })
	@IsOptional()
	@IsEnum(StructureRateBasis)
	@MultiORMColumn({ type: 'varchar', length: 16, default: StructureRateBasis.VALUATION })
	rateBasis!: StructureRateBasis;

	/** The buying price list, when the rates come from one. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	priceListId?: ID | null;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	withOperations!: boolean;

	/** One operating cost for the yielded quantity, instead of operations. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	flatOperatingCost?: DecimalString | null;

	@ApiProperty({ enum: StructureIssueMode })
	@IsOptional()
	@IsEnum(StructureIssueMode)
	@MultiORMColumn({ type: 'varchar', length: 12, default: StructureIssueMode.WORK_ORDER })
	issueMode!: StructureIssueMode;

	/** None takes the organization's default. */
	@ApiPropertyOptional({ enum: StructureConsumptionBasis })
	@IsOptional()
	@IsEnum(StructureConsumptionBasis)
	@MultiORMColumn({ type: 'varchar', length: 12, nullable: true })
	consumptionBasis?: StructureConsumptionBasis | null;

	/** Of an item that is not stocked: its components are merged into every structure that uses it. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isPhantom!: boolean;

	/** Whether its operations yield intermediate items. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	usesStepOutputs!: boolean;

	/** Its components are stated as percentages of the batch. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isPercentFormula!: boolean;

	/** The expected loss, below 100 percent; the quantity follows from it, or it from the quantity. */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...PERCENT_COLUMN, nullable: true })
	processLossPercent?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	processLossQuantity?: DecimalString | null;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	inspectionRequired!: boolean;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	inspectionTemplateId?: ID | null;

	/** Copied to the work orders made from it, as the default target is. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	defaultSourceWarehouseId?: ID | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	defaultTargetWarehouseId?: ID | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	projectId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	/** Whether its read-only view, without costs, is public. */
	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isPublished!: boolean;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	publicImageId?: ID | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	publicDescription?: string | null;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	publicShowComponents!: boolean;

	@ApiProperty({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	publicShowOperations!: boolean;

	/*
	|--------------------------------------------------------------------------
	| Cost figures, computed by the server and empty until the first costing
	|--------------------------------------------------------------------------
	*/

	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	componentCost?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	operatingCost?: DecimalString | null;

	/** What its secondary outputs take off. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	secondaryCredit?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	totalCost?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	unitCost?: DecimalString | null;

	/** The total in the organization's currency, as the unit cost below. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	orgTotalCost?: DecimalString | null;

	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...AMOUNT_COLUMN, nullable: true })
	orgUnitCost?: DecimalString | null;

	/** From the structure's currency to the organization's. */
	@ApiPropertyOptional({ type: () => String, readOnly: true })
	@MultiORMColumn({ ...RATE_COLUMN, nullable: true })
	costRate?: DecimalString | null;

	@ApiPropertyOptional({ type: () => Date, readOnly: true })
	@MultiORMColumn({ type: Date, nullable: true })
	costedAt?: Date | null;

	@ApiPropertyOptional({ type: () => Object, readOnly: true })
	@JsonColumn<IStructureCostFacts>({ nullable: true, forceType: 'text' })
	costBasisFacts?: IStructureCostFacts | null;

	/** Something it is computed from changed since, or it was never costed. */
	@ApiProperty({ type: () => Boolean, readOnly: true })
	@MultiORMColumn({ type: 'boolean', default: true })
	costStale!: boolean;

	/*
	|--------------------------------------------------------------------------
	| Kept by the server
	|--------------------------------------------------------------------------
	*/

	/** The change request it is released through. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid', readOnly: true })
	@MultiORMColumn({ type: 'uuid', nullable: true })
	changeRequestId?: ID | null;

	/** The design it was built from. */
	@ApiPropertyOptional({ type: () => String, format: 'uuid', readOnly: true })
	@MultiORMColumn({ type: 'uuid', nullable: true })
	designId?: ID | null;

	/**
	 * A digest of its explosion, so that recomputing an unchanged one writes nothing. The tenant export leaves it empty, as
	 * it leaves the explosion out: an imported structure that kept it would pass for one whose rows are written.
	 */
	@ApiPropertyOptional({ type: () => String, maxLength: 64, readOnly: true })
	@ExportRedacted({ blank: true })
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	explosionHash?: string | null;

	/** Raised by every write of the server; a writer states the one it read. */
	@ApiProperty({ type: () => Number, readOnly: true })
	@MultiORMColumn({ type: 'integer', default: 1 })
	lockVersion!: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The routing its operations were pulled from. */
	@MultiORMManyToOne(() => Routing, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	routing?: Routing | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid' })
	@IsOptional()
	@IsUUID()
	@RelationId((it: BillOfMaterials) => it.routing)
	@ColumnIndex('IDX_bill_of_materials_routing')
	@MultiORMColumn({ nullable: true, relationId: true })
	routingId?: ID | null;

	@MultiORMManyToOne(() => BillOfMaterials, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	previousVersion?: BillOfMaterials | null;

	@ApiPropertyOptional({ type: () => String, format: 'uuid', readOnly: true })
	@RelationId((it: BillOfMaterials) => it.previousVersion)
	@ColumnIndex('IDX_bill_of_materials_previous_version')
	@MultiORMColumn({ nullable: true, relationId: true })
	previousVersionId?: ID | null;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	@MultiORMOneToMany(() => BillOfMaterialsLine, (line) => line.billOfMaterials)
	lines?: BillOfMaterialsLine[];

	@MultiORMOneToMany(() => BillOfMaterialsOutput, (output) => output.billOfMaterials)
	outputs?: BillOfMaterialsOutput[];

	@MultiORMOneToMany(() => BillOfMaterialsOperation, (operation) => operation.billOfMaterials)
	operations?: BillOfMaterialsOperation[];
}
