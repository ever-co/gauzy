import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsArray, IsNotEmpty, IsOptional, IsString, IsUUID, IsUrl, MaxLength, ValidateNested } from 'class-validator';
import { ID } from '@gauzy/contracts';
import { TenantOrganizationBaseDTO } from '@gauzy/core';
import { BlankAsNull } from '../../shared/dto/item-write.transforms';

/** The name and description of a brand in one language. */
export class BrandTranslationDTO {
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

	@ApiPropertyOptional({ type: () => String })
	@BlankAsNull()
	@IsOptional()
	@IsString()
	readonly description?: string;
}

/**
 * Brand request DTO validation. The organization may be left out: the service takes the caller's.
 */
export class BrandDTO extends PartialType(TenantOrganizationBaseDTO) {
	@ApiProperty({ type: () => String, maxLength: 64, description: 'Held by one brand of the organization' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	readonly code: string;

	@ApiProperty({ type: () => String, maxLength: 255, description: 'The name in the default language' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	readonly name: string;

	@ApiPropertyOptional({ type: () => String })
	@BlankAsNull()
	@IsOptional()
	@IsString()
	readonly description?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@BlankAsNull()
	@IsOptional()
	@IsUrl({ protocols: ['http', 'https'] })
	@MaxLength(512)
	readonly website?: string;

	@ApiPropertyOptional({ type: () => String, description: 'An image asset; null removes the logo' })
	@IsOptional()
	@IsUUID()
	readonly logoId?: ID;

	@ApiPropertyOptional({
		type: () => BrandTranslationDTO,
		isArray: true,
		description: 'Every translation the brand keeps: a language left out of the list is removed'
	})
	@IsOptional()
	@IsArray()
	@ValidateNested({ each: true })
	@Type(() => BrandTranslationDTO)
	readonly translations?: BrandTranslationDTO[];
}
