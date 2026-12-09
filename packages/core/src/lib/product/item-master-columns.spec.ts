// Must stay first: loads the entity graph before anything else pulls an entity.
import 'reflect-metadata';
import '../core/entities/internal';

import { getMetadataArgsStorage } from 'typeorm';
import { getMetadataStorage } from 'class-validator';
import { Unit } from '../measurement/unit.entity';
import { ProductOptionGroup } from '../product-option/product-option-group.entity';
import { ProductOption } from '../product-option/product-option.entity';
import { ProductVariantSetting } from '../product-setting/product-setting.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { CreateProductDTO, UpdateProductDTO } from './dto';
import { Product } from './product.entity';

/**
 * The item master columns on the core item entities, as the migration `ExtendItemMasterColumns1791000022900` adds
 * them: each one nullable, or a mark defaulted to false, so a row written without them saves as before; and none of
 * them reaches the existing product DTOs.
 */
type EntityClass = new () => object;

const NULLABLE_COLUMNS: ReadonlyArray<[string, EntityClass, readonly string[]]> = [
	[
		'Product',
		Product,
		[
			'brandId',
			'endOfLifeAt',
			'warrantyDays',
			'shelfLifeDays',
			'minOrderQuantity',
			'orderMultiple',
			'leadTimeDays',
			'leadTimeBufferDays',
			'maxDiscountPercent',
			'overDeliveryAllowancePercent',
			'overBillingAllowancePercent',
			'deferredRevenueMonths',
			'deferredExpenseMonths',
			'withholdingCategoryId',
			'variantBasis',
			'normalizedName',
			'plainSummary'
		]
	],
	['ProductVariant', ProductVariant, ['localFields']],
	['ProductOptionGroup', ProductOptionGroup, ['attributeId']],
	['ProductOption', ProductOption, ['attributeValueId']],
	['Unit', Unit, ['commonCode']]
];

const FALSE_FLAGS: ReadonlyArray<[string, EntityClass, readonly string[]]> = [
	['Product', Product, ['hasVariants']],
	[
		'ProductVariantSetting',
		ProductVariantSetting,
		[
			'isService',
			'isFixedAsset',
			'isCustomerProvided',
			'isSubcontracted',
			'usedInManufacturing',
			'isDropShip',
			'allowsAlternatives',
			'isCommissionEligible',
			'isBundle',
			'isKit',
			'priceOnList'
		]
	]
];

const NEW_PRODUCT_FIELDS = [...NULLABLE_COLUMNS[0][2], 'hasVariants'];

function columnOf(target: EntityClass, propertyName: string) {
	return getMetadataArgsStorage().columns.find(
		(column) => column.target === target && column.propertyName === propertyName
	);
}

function validatedProperties(target: EntityClass): string[] {
	return getMetadataStorage()
		.getTargetValidationMetadatas(target, '', true, false)
		.map((metadata) => metadata.propertyName);
}

describe('item master columns on the core item entities', () => {
	it.each(NULLABLE_COLUMNS)('%s maps each new column as nullable', (_name, target, properties) => {
		for (const property of properties) {
			expect({ property, nullable: columnOf(target, property)?.options.nullable }).toEqual({
				property,
				nullable: true
			});
		}
	});

	it.each(FALSE_FLAGS)('%s maps each new mark as a boolean defaulted to false', (_name, target, properties) => {
		for (const property of properties) {
			const options = columnOf(target, property)?.options;
			expect({ property, type: options?.type, default: options?.default }).toEqual({
				property,
				type: 'boolean',
				default: false
			});
		}
	});

	it('keeps the existing variant setting defaults', () => {
		expect(columnOf(ProductVariantSetting, 'canBeSold')?.options.default).toBe(true);
		expect(columnOf(ProductVariantSetting, 'trackInventory')?.options.default).toBe(false);
	});

	it('stores the local fields of a variant as JSON in a text column', () => {
		expect(columnOf(ProductVariant, 'localFields')?.options.type).toBe('text');
	});

	it('leaves the existing product DTOs as they are: none of the new fields is accepted or required there', () => {
		for (const dto of [CreateProductDTO, UpdateProductDTO]) {
			const properties = validatedProperties(dto);
			expect(properties).toContain('code');
			expect(properties.filter((property) => NEW_PRODUCT_FIELDS.includes(property))).toEqual([]);
		}
	});
});
