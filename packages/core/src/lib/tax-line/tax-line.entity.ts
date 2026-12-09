import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUUID, Length, MaxLength, MinLength } from 'class-validator';
import { CurrencyCode, DecimalString, ITaxLine, ID, TaxLineOwnerType } from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, JsonColumn, MultiORMColumn, MultiORMEntity } from '../core/decorators/entity';
import { ColumnNumericTransformerPipe } from '../shared/pipes';
import { MikroOrmTaxLineRepository } from './repository/mikro-orm-tax-line.repository';

/**
 * One rate's contribution to the tax of one owner.
 *
 * The breakdown of a taxed document is rows rather than a single amount so that a compound or
 * multi-jurisdiction tax is fully represented and can be explained line by line: an accountant asks
 * which rate produced which amount on which base, and a column cannot answer that.
 *
 * `name` and `rate` are snapshots taken when the tax was computed. Renaming a rate must not rewrite
 * what an already placed document was charged, and a recomputation rewrites the rows inside the
 * transaction that recomputes them rather than mutating them in place.
 *
 * `taxRateId` is a plain identifier rather than a relation: the rate table is contributed by the tax
 * capability, and the ledger has to be usable by an installation that computes tax through an external
 * engine or from a legacy per-variant rate — which is exactly why the column is nullable and why
 * `providerKey` exists next to it.
 *
 * The document, organization-currency, recovery, account, override and trace columns are written by the tax
 * capability's document tax; the tax capability's migrations add them, as they add the part and regime columns. A
 * line that names no document (a cart or an order line) leaves them empty.
 */
@ColumnIndex('IDX_tax_line_document', ['tenantId', 'organizationId', 'documentType', 'documentId'], {
	where: '"documentId" IS NOT NULL'
})
@MultiORMEntity('tax_line', { mikroOrmRepository: () => MikroOrmTaxLineRepository })
export class TaxLine extends TenantOrganizationBaseEntity implements ITaxLine {
	/**
	 * What the line is the breakdown of.
	 */
	@ApiProperty({ type: () => String, enum: TaxLineOwnerType })
	@IsEnum(TaxLineOwnerType)
	@ColumnIndex()
	@MultiORMColumn({ type: 'varchar', length: 24, default: TaxLineOwnerType.CART_LINE })
	ownerType: TaxLineOwnerType;

	/**
	 * Id of the owning row. Polymorphic by design, so it is a plain identifier rather than a relation.
	 */
	@ApiProperty({ type: () => String })
	@IsUUID()
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid' })
	ownerId: ID;

	/**
	 * The rate row that applied; null when the rate came from an external engine or from a legacy
	 * per-variant value.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@ColumnIndex()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	taxRateId?: ID;

	/**
	 * Jurisdiction or rate code, for example `US-CA-SALES`.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	code?: string;

	/**
	 * The rate's name at calculation time.
	 */
	@ApiProperty({ type: () => String })
	@IsString()
	@MinLength(1)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name: string;

	/**
	 * The rate as a fraction — `0.200000` for twenty percent. A fraction rather than a percentage, so
	 * that a rate is applied by one multiplication and no caller has to remember to divide by a hundred.
	 */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ type: 'numeric', precision: 9, scale: 6, transformer: new ColumnNumericTransformerPipe() })
	rate: DecimalString;

	/**
	 * Whether the line compounds on the running total of the earlier lines of the same owner.
	 */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isCompound: boolean;

	/**
	 * Whether the line's amount is already inside the price, which is what tells a totals writer not to
	 * add it a second time.
	 */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isInclusive: boolean;

	/**
	 * The amount the rate was applied to: the owner's net for a plain rate, the net plus every already
	 * rounded preceding tax amount for a compound one.
	 */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ type: 'numeric', precision: 20, scale: 6, transformer: new ColumnNumericTransformerPipe() })
	baseAmount: DecimalString;

	/**
	 * The resulting tax amount, rounded once at the currency's scale.
	 */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ type: 'numeric', precision: 20, scale: 6, transformer: new ColumnNumericTransformerPipe() })
	amount: DecimalString;

	/**
	 * Currency of the amounts. Must equal the owner's currency.
	 */
	@ApiProperty({ type: () => String })
	@IsString()
	@Length(3, 3)
	@MultiORMColumn({ type: 'varchar', length: 3 })
	currency: CurrencyCode;

	/**
	 * External tax engine that produced the line, when one did.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	providerKey?: string;

	/**
	 * Jurisdiction name, engine request id, exemption reason.
	 */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<Record<string, unknown>>({ nullable: true })
	metadata?: Record<string, unknown>;

	/**
	 * The type the business document engine registered the owning document under, for example `invoice`.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MaxLength(48)
	@MultiORMColumn({ type: 'varchar', length: 48, nullable: true })
	documentType?: string;

	/**
	 * Id of the owning document. Polymorphic, like the owner, so it is a plain identifier.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	documentId?: ID;

	/**
	 * What the owner is on its document: a line or a charge.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MaxLength(16)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	lineKind?: string;

	/**
	 * Why a zero amount is zero: zero-rated, exempt, outside the scope, or accounted for by the buyer.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MaxLength(24)
	@MultiORMColumn({ type: 'varchar', length: 24, nullable: true })
	zeroKind?: string;

	/**
	 * The organization's currency, which the organization-currency amounts are stated in.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@Length(3, 3)
	@MultiORMColumn({ type: 'varchar', length: 3, nullable: true })
	organizationCurrency?: CurrencyCode;

	/**
	 * The base in the organization's currency.
	 */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	organizationBaseAmount?: DecimalString;

	/**
	 * The amount in the organization's currency.
	 */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	organizationAmount?: DecimalString;

	/**
	 * The share of a purchase-side amount that cannot be deducted.
	 */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	nonRecoverableAmount?: DecimalString;

	/**
	 * The share added to the item's cost for stock valuation, which never reaches the document total.
	 */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	costAmount?: DecimalString;

	/**
	 * The rate the organization-currency amounts were converted at.
	 */
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 10,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	exchangeRate?: DecimalString;

	/**
	 * The ledger account the amount is posted to. No foreign key: the chart of accounts belongs to another
	 * capability.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	ledgerAccountId?: ID;

	/**
	 * Whether a person corrected the line by hand, which stops its re-resolution.
	 */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isManual: boolean;

	/**
	 * The user who corrected the line by hand.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	overriddenById?: ID;

	/**
	 * Why the line was corrected by hand.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	overrideReason?: string;

	/**
	 * The reasons behind the line (regime, category, rate and the rules evaluated), read back as "Why this tax?".
	 */
	@ApiPropertyOptional({ type: () => Object })
	@IsOptional()
	@JsonColumn<Record<string, unknown>>({ nullable: true, forceType: 'text' })
	trace?: Record<string, unknown>;
}
