import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PartialType } from '@nestjs/mapped-types';
import { Transform } from 'class-transformer';
import { IsISO31661Alpha2, IsNotEmpty, IsOptional, IsString, IsUUID, IsUrl, MaxLength } from 'class-validator';
import { ID } from '@gauzy/contracts';
import { TenantOrganizationBaseDTO } from '@gauzy/core';
import { BlankAsNull } from '../../shared/dto/item-write.transforms';

/**
 * Manufacturer request DTO validation. The organization may be left out: the service takes the caller's.
 */
export class ManufacturerDTO extends PartialType(TenantOrganizationBaseDTO) {
	@ApiProperty({ type: () => String, maxLength: 64, description: 'Held by one manufacturer of the organization' })
	@IsNotEmpty()
	@IsString()
	@MaxLength(64)
	readonly shortName: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 255 })
	@BlankAsNull()
	@IsOptional()
	@IsString()
	@MaxLength(255)
	readonly fullName?: string;

	@ApiPropertyOptional({ type: () => String, maxLength: 512 })
	@BlankAsNull()
	@IsOptional()
	@IsUrl({ protocols: ['http', 'https'] })
	@MaxLength(512)
	readonly website?: string;

	@ApiPropertyOptional({ type: () => String, minLength: 2, maxLength: 2, example: 'DE' })
	@Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() || null : value))
	@IsOptional()
	@IsISO31661Alpha2()
	readonly countryCode?: string;

	@ApiPropertyOptional({ type: () => String, description: 'An image asset; null removes the logo' })
	@IsOptional()
	@IsUUID()
	readonly logoId?: ID;
}
