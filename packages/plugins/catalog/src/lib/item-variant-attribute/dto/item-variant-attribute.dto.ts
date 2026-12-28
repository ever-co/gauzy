import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
	ArrayMaxSize,
	IsArray,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min,
	ValidateNested
} from 'class-validator';
import { ID } from '@gauzy/contracts';
import { ATTRIBUTE_NUMBER_LIMIT, ATTRIBUTE_NUMBER_SCALE } from '../../item-attribute/item-attribute.rules';
import { DecimalAsNumber } from '../../shared/dto/item-write.transforms';

/** More attributes than an item is described with. */
const MAX_ATTRIBUTES_AT_ONCE = 200;

/** The value of a range or a text attribute: exactly one of the two. */
export class AttributeValueDTO {
	@ApiPropertyOptional({ type: () => Number, description: 'The value of a range attribute' })
	@DecimalAsNumber()
	@IsOptional()
	@IsNumber({ maxDecimalPlaces: ATTRIBUTE_NUMBER_SCALE })
	@Min(-ATTRIBUTE_NUMBER_LIMIT)
	@Max(ATTRIBUTE_NUMBER_LIMIT)
	readonly numericValue?: number;

	@ApiPropertyOptional({ type: () => String, maxLength: 255, description: 'The value of a text attribute' })
	@IsOptional()
	@IsString()
	@MaxLength(255)
	readonly textValue?: string;
}

/** Create Item Variant Attribute request DTO validation. */
export class CreateItemVariantAttributeDTO extends AttributeValueDTO {
	@ApiProperty({ type: () => String })
	@IsUUID()
	readonly variantId: ID;

	@ApiProperty({ type: () => String })
	@IsUUID()
	readonly attributeId: ID;
}

/** Update Item Variant Attribute request DTO validation: the variant and the attribute of a value stay. */
export class UpdateItemVariantAttributeDTO extends AttributeValueDTO {}

/** What a variant is, by one attribute. Without a value, or with null, the variant no longer has one. */
export class VariantAttributeChoiceDTO extends AttributeValueDTO {
	@ApiProperty({ type: () => String })
	@IsUUID()
	readonly attributeId: ID;

	@ApiPropertyOptional({ type: () => String, description: 'One of the values of a list attribute' })
	@IsOptional()
	@IsUUID()
	readonly attributeValueId?: ID;
}

/** The attributes of a variant a request sets. An attribute that is not in the list keeps its value. */
export class SetVariantAttributesDTO {
	@ApiProperty({ type: () => VariantAttributeChoiceDTO, isArray: true })
	@IsArray()
	@ArrayMaxSize(MAX_ATTRIBUTES_AT_ONCE)
	@ValidateNested({ each: true })
	@Type(() => VariantAttributeChoiceDTO)
	readonly values: VariantAttributeChoiceDTO[];
}
