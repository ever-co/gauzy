import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { MultiORMColumn, TenantOrganizationBaseEntity } from '@gauzy/core';

/**
 * A row a country pack may install, rates and regimes today. It names the pack and the version that installed it,
 * and whether the organization edited it since: a pack update keeps such an edit. A row the organization wrote
 * itself names no pack.
 */
export abstract class TaxPackBaseEntity extends TenantOrganizationBaseEntity {
	/**
	 * The country pack that installed the row.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MaxLength(64)
	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	sourcePackKey?: string;

	/**
	 * The version of the pack that installed or last updated the row.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MaxLength(32)
	@MultiORMColumn({ type: 'varchar', length: 32, nullable: true })
	sourcePackVersion?: string;

	/**
	 * Whether the organization edited the row after its pack installed it.
	 */
	@ApiProperty({ type: () => Boolean, default: false })
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isLocallyModified: boolean;
}
