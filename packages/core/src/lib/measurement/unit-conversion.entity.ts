import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DecimalString, ID, IUnitConversion, UnitConversionScopeKey } from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	migrationOwnedTable,
	migrationOwnedUniqueIndex
} from '../core/decorators/entity';
import { ColumnDecimalStringTransformerPipe } from '../shared/pipes';
import { MikroOrmUnitConversionRepository } from './repository/mikro-orm-unit-conversion.repository';

/**
 * How many stock units one `unitId` holds for an item, a variant or the whole organization: a case of 12 pieces, a
 * bag of 25 kg. It overrides the family factor of the unit for that scope, and is how a unit of another family is
 * converted at all.
 *
 * The item and the variant are nullable, so they cannot carry the uniqueness portably: `scopeKey` folds them into
 * one value (`unitConversionScopeKey` of the contracts), written with them, and one live conversion per
 * organization, scope and unit holds on every database.
 */
@ColumnIndex(
	'UQ_unit_conversion_scope_unit',
	['organizationId', 'scopeKey', 'unitId'],
	migrationOwnedUniqueIndex('"deletedAt" IS NULL')
)
@ColumnIndex('IDX_unit_conversion_product', ['productId'])
@ColumnIndex('IDX_unit_conversion_variant', ['variantId'])
@ColumnIndex('IDX_unit_conversion_unit', ['unitId'])
@MultiORMEntity('unit_conversion', migrationOwnedTable({ mikroOrmRepository: () => MikroOrmUnitConversionRepository }))
export class UnitConversion extends TenantOrganizationBaseEntity implements IUnitConversion {
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	productId?: ID;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@MultiORMColumn({ type: 'uuid', nullable: true })
	variantId?: ID;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	unitId: ID;

	/**
	 * Stock units per one `unitId`, above zero, at the precision of the unit factors.
	 */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({
		type: 'numeric',
		precision: 24,
		scale: 12,
		transformer: new ColumnDecimalStringTransformerPipe(24, 12)
	})
	factor: DecimalString;

	/**
	 * Overrides the decimal places of the unit for this conversion; null follows the unit.
	 */
	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', nullable: true })
	isWholeNumber?: boolean;

	@ApiProperty({ type: () => String, maxLength: 48 })
	@IsString()
	@MaxLength(48)
	@MultiORMColumn({ type: 'varchar', length: 48 })
	scopeKey: UnitConversionScopeKey;
}
