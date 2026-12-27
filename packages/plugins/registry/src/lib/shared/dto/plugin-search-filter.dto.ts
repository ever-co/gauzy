import { PluginStatus, PluginType } from '@gauzy/contracts';
import { BaseQueryDTO } from '@gauzy/core';
import { parseToBoolean } from '@gauzy/utils';
import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsBoolean, IsDate, IsEnum, IsIn, IsNumber, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { IPlugin } from '../models';

/**
 * Allowlist of columns that may be used in the SQL `ORDER BY` clause.
 * MUST stay in sync with the columns interpolated by SearchPluginsQueryHandler.
 * Keeping this as a runtime `@IsIn` check (not just the compile-time union below)
 * is what prevents SQL injection via the `sortBy` parameter.
 */
export const PLUGIN_SORTABLE_FIELDS = [
	'name',
	'author',
	'status',
	'uploadedAt',
	'lastDownloadedAt',
	'downloadCount',
	'createdAt',
	'updatedAt'
] as const;

/** Allowed SQL sort directions. */
export const PLUGIN_SORT_DIRECTIONS = ['ASC', 'DESC'] as const;

/** Whether a value of the query string is empty, alone or in a list: `?isVerified=`, `?isVerified[]=`. */
const isEmpty = (value: unknown): boolean =>
	Array.isArray(value) ? value.every((item) => isEmpty(item)) : typeof value === 'string' && !value.trim();

/** Parses a value of the query string. An empty one is no filter, and neither `false`, `0` nor an invalid date. */
const toOptional =
	<T>(parse: (value: any) => T) =>
	({ value }: { value: unknown }): T | undefined =>
		isEmpty(value) ? undefined : parse(value);

const toDate = (value: any): Date => new Date(value);
const asIs = <T>(value: T): T => value;

/**
 * DTO for plugin search and filtering functionality
 */
export class PluginSearchFilterDTO extends PartialType(BaseQueryDTO<IPlugin>) {
	@ApiPropertyOptional({
		description: 'Search text to filter plugins by name, description, or author',
		example: 'time tracking'
	})
	@IsOptional()
	@IsString()
	readonly search?: string;

	@ApiPropertyOptional({
		description: 'Filter by plugin name (exact match)',
		example: 'Gauzy Time Tracker'
	})
	@IsOptional()
	@IsString()
	readonly name?: string;

	@ApiPropertyOptional({
		description: 'Filter by plugin description (partial match)',
		example: 'track time'
	})
	@IsOptional()
	@IsString()
	readonly description?: string;

	@ApiPropertyOptional({
		description: 'Filter by plugin type: one, or a list of which any may match',
		enum: PluginType,
		example: PluginType.DESKTOP
	})
	@IsOptional()
	@Transform(toOptional(asIs))
	@IsEnum(PluginType, { each: true })
	readonly type?: PluginType | PluginType[];

	@ApiPropertyOptional({
		description: 'Filter by plugin status: one, or a list of which any may match',
		enum: PluginStatus,
		example: PluginStatus.ACTIVE
	})
	@IsOptional()
	@Transform(toOptional(asIs))
	@IsEnum(PluginStatus, { each: true })
	readonly status?: PluginStatus | PluginStatus[];

	@ApiPropertyOptional({
		description: 'Filter by active state',
		example: true
	})
	@IsOptional()
	@IsBoolean()
	@Transform(toOptional(parseToBoolean))
	readonly isActive?: boolean;

	@ApiPropertyOptional({
		description: 'Filter by plugin category ID: one, or a list of which any may match',
		example: 'uuid-string'
	})
	@IsOptional()
	@Transform(toOptional(asIs))
	@IsUUID(4, { each: true, message: 'Category ID must be a valid UUID' })
	readonly categoryId?: string | string[];

	@ApiPropertyOptional({
		description: 'Filter by plugin author',
		example: 'Gauzy Team'
	})
	@IsOptional()
	@IsString()
	readonly author?: string;

	@ApiPropertyOptional({
		description: 'Filter by plugin license: one, or a list of which any may match',
		example: 'MIT'
	})
	@IsOptional()
	@Transform(toOptional(asIs))
	@IsString({ each: true })
	readonly license?: string | string[];

	@ApiPropertyOptional({
		description: 'Filter by user who uploaded the plugin',
		example: 'uuid-string'
	})
	@IsOptional()
	@Transform(toOptional(asIs))
	@IsUUID(4, { message: 'Uploaded by ID must be a valid UUID' })
	readonly uploadedById?: string;

	@ApiPropertyOptional({
		description: 'Filter plugins uploaded after this date',
		example: '2024-01-01T00:00:00.000Z'
	})
	@IsOptional()
	@Transform(toOptional(toDate))
	@IsDate()
	readonly uploadedAfter?: Date;

	@ApiPropertyOptional({
		description: 'Filter plugins uploaded before this date',
		example: '2024-12-31T23:59:59.999Z'
	})
	@IsOptional()
	@Transform(toOptional(toDate))
	@IsDate()
	readonly uploadedBefore?: Date;

	@ApiPropertyOptional({
		description: 'Filter plugins downloaded after this date',
		example: '2024-01-01T00:00:00.000Z'
	})
	@IsOptional()
	@Transform(toOptional(toDate))
	@IsDate()
	readonly downloadedAfter?: Date;

	@ApiPropertyOptional({
		description: 'Filter plugins downloaded before this date',
		example: '2024-12-31T23:59:59.999Z'
	})
	@IsOptional()
	@Transform(toOptional(toDate))
	@IsDate()
	readonly downloadedBefore?: Date;

	@ApiPropertyOptional({
		description: 'Filter by minimum download count',
		example: 10,
		minimum: 0
	})
	@IsOptional()
	@Transform(toOptional(Number))
	@IsNumber({}, { message: 'Minimum downloads must be a valid number' })
	@Min(0, { message: 'Minimum downloads must be at least 0' })
	readonly minDownloads?: number;

	@ApiPropertyOptional({
		description: 'Filter by maximum download count',
		example: 1000,
		minimum: 0
	})
	@IsOptional()
	@Transform(toOptional(Number))
	@IsNumber({}, { message: 'Maximum downloads must be a valid number' })
	@Min(0, { message: 'Maximum downloads must be at least 0' })
	readonly maxDownloads?: number;

	@ApiPropertyOptional({
		description: 'Filter by version number',
		example: '1.0.0'
	})
	@IsOptional()
	@IsString()
	readonly version?: string;

	@ApiPropertyOptional({
		description: 'Filter by plugin tags',
		example: ['time-tracking', 'productivity'],
		type: [String]
	})
	@IsOptional()
	@Transform(toOptional(asIs))
	@IsArray()
	@IsString({ each: true })
	readonly tags?: string[];

	@ApiPropertyOptional({
		description: 'Include only plugins installed in the tenant of the caller',
		example: true
	})
	@IsOptional()
	@IsBoolean()
	@Transform(toOptional(parseToBoolean))
	readonly hasInstallations?: boolean;

	@ApiPropertyOptional({
		description: 'Include only verified plugins',
		example: true
	})
	@IsOptional()
	@IsBoolean()
	@Transform(toOptional(parseToBoolean))
	readonly isVerified?: boolean;

	@ApiPropertyOptional({
		description: 'Include only featured plugins',
		example: true
	})
	@IsOptional()
	@IsBoolean()
	@Transform(toOptional(parseToBoolean))
	readonly isFeatured?: boolean;

	@ApiPropertyOptional({
		description: 'Filter by minimum plan price, whatever its currency. A plugin without a paid plan costs 0',
		example: 1,
		minimum: 0
	})
	@IsOptional()
	@Transform(toOptional(Number))
	@IsNumber({}, { message: 'Minimum price must be a valid number' })
	@Min(0, { message: 'Minimum price must be at least 0' })
	readonly minPrice?: number;

	@ApiPropertyOptional({
		description: 'Filter by maximum plan price, whatever its currency. A plugin without a paid plan costs 0',
		example: 50,
		minimum: 0
	})
	@IsOptional()
	@Transform(toOptional(Number))
	@IsNumber({}, { message: 'Maximum price must be a valid number' })
	@Min(0, { message: 'Maximum price must be at least 0' })
	readonly maxPrice?: number;

	@ApiPropertyOptional({
		description: 'Page number for pagination',
		example: 1,
		minimum: 1
	})
	@IsOptional()
	@Type(() => Number)
	@IsNumber({}, { message: 'Page must be a valid number' })
	@Min(1, { message: 'Page must be at least 1' })
	readonly page?: number;

	@ApiPropertyOptional({
		description: 'Number of items per page',
		example: 10,
		minimum: 1,
		maximum: 100
	})
	@IsOptional()
	@Type(() => Number)
	@IsNumber({}, { message: 'Limit must be a valid number' })
	@Min(1, { message: 'Limit must be at least 1' })
	@Max(100, { message: 'Limit must not exceed 100' })
	readonly limit?: number;

	@ApiPropertyOptional({
		description: 'Sort field',
		example: 'name',
		enum: PLUGIN_SORTABLE_FIELDS
	})
	@IsOptional()
	@IsIn(PLUGIN_SORTABLE_FIELDS)
	readonly sortBy?: (typeof PLUGIN_SORTABLE_FIELDS)[number];

	@ApiPropertyOptional({
		description: 'Sort direction',
		example: 'ASC',
		enum: PLUGIN_SORT_DIRECTIONS
	})
	@IsOptional()
	// Normalize case so legacy clients sending `asc`/`desc` keep working, then enforce the allowlist.
	@Transform(({ value }) => (typeof value === 'string' ? value.toUpperCase() : value))
	@IsIn(PLUGIN_SORT_DIRECTIONS)
	readonly sortDirection?: (typeof PLUGIN_SORT_DIRECTIONS)[number];
}
