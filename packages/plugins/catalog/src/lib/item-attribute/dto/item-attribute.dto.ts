import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import {
	IsArray,
	IsEnum,
	IsInt,
	IsNotEmpty,
	IsOptional,
	IsString,
	Max,
	MaxLength,
	Min,
	ValidateNested
} from 'class-validator';
import { TenantOrganizationBaseDTO } from '@gauzy/core';
import { ItemAttributeKind } from '../../item-master.types';
import { AttributeNumber } from './attribute-number.decorator';

/** The largest position a list of attributes or values can hold. */
export const MAX_POSITION = 1_000_000;

/** The name of an attribute in one language. */
export class ItemAttributeTranslationDTO {
	@ApiProperty({ type: () => String, maxLength: 8, example: 'fr' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(8)
	readonly languageCode: string;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	readonly name: string;
}

/**
 * Item attribute request DTO validation. The organization may be left out: the service takes the caller's.
 */
export class ItemAttributeDTO extends PartialType(TenantOrganizationBaseDTO) {
	@ApiProperty({ type: () => String, maxLength: 64, description: 'Held by one attribute of the organization' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	readonly code: string;

	@ApiProperty({ type: () => String, maxLength: 255, description: 'The name in the default language' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	readonly name: string;

	@ApiProperty({ type: () => String, enum: ItemAttributeKind })
	@IsEnum(ItemAttributeKind)
	readonly kind: ItemAttributeKind;

	@ApiPropertyOptional({ type: () => Number, description: 'The lowest number of a range attribute' })
	@IsOptional()
	@AttributeNumber()
	readonly rangeMin?: number;

	@ApiPropertyOptional({ type: () => Number, description: 'The highest number of a range attribute' })
	@IsOptional()
	@AttributeNumber()
	readonly rangeMax?: number;

	@ApiPropertyOptional({ type: () => Number, description: 'The step from the lowest number; none allows any number' })
	@IsOptional()
	@AttributeNumber()
	readonly rangeStep?: number;

	@ApiPropertyOptional({ type: () => Number, minimum: 0, default: 0 })
	@IsOptional()
	@IsInt()
	@Min(0)
	@Max(MAX_POSITION)
	readonly position?: number;

	@ApiPropertyOptional({
		type: () => ItemAttributeTranslationDTO,
		isArray: true,
		description: 'Every translation the attribute keeps: a language left out of the list is removed'
	})
	@IsOptional()
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => ItemAttributeTranslationDTO)
	readonly translations?: ItemAttributeTranslationDTO[];
}
