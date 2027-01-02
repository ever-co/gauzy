import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { MAX_POSITION } from '../../item-attribute/dto/item-attribute.dto';
import { BlankAsNull } from '../../shared/dto/item-write.transforms';

/** A value in one language. */
export class ItemAttributeValueTranslationDTO {
	@ApiProperty({ type: () => String, maxLength: 8, example: 'fr' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(8)
	readonly languageCode: string;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	readonly value: string;
}

/** Item attribute value request DTO validation. The attribute, and with it the organization, is in the path. */
export class ItemAttributeValueDTO {
	@ApiProperty({ type: () => String, maxLength: 255, description: 'The value in the default language' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	readonly value: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 32, description: 'What the value adds to a variant code' })
	@BlankAsNull()
	@IsOptional()
	@IsString()
	@MaxLength(32)
	readonly abbreviation?: string;

	@ApiPropertyOptional({ type: () => Number, minimum: 0, description: 'None puts a new value last' })
	@IsOptional()
	@IsInt()
	@Min(0)
	@Max(MAX_POSITION)
	readonly position?: number;

	@ApiPropertyOptional({
		type: () => ItemAttributeValueTranslationDTO,
		isArray: true,
		description: 'Every translation the value keeps: a language left out of the list is removed'
	})
	@IsOptional()
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => ItemAttributeValueTranslationDTO)
	readonly translations?: ItemAttributeValueTranslationDTO[];
}
