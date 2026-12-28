import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { isMySQL } from '@gauzy/config';
import {
	ChartTemplateOrigin,
	ChartTemplateReviewStatus,
	IChartTemplate,
	IChartTemplateDocument,
	ID
} from '@gauzy/contracts';
import {
	DELETED_KEY,
	JsonColumn,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMPartialUniqueIndex,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmChartTemplateRepository } from './repository/mikro-orm-chart-template.repository';

/**
 * A chart a tenant saved to reuse (`chart_template`). It belongs to the tenant, so its row names no organization; the
 * shipped templates and those of other plugins live in code and are listed with these rows.
 */
@MultiORMEntity('chart_template', { mikroOrmRepository: () => MikroOrmChartTemplateRepository })
@MultiORMPartialUniqueIndex(
	'UQ_chart_template_tenant_key_version',
	['tenantId', 'key', 'version'],
	'"deletedAt" IS NULL',
	['tenantId', 'key', 'version', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
export class ChartTemplate extends TenantOrganizationBaseEntity implements IChartTemplate {
	/** The same in every version of the template. */
	@ApiProperty({ type: () => String, maxLength: 96 })
	@IsString()
	@MaxLength(96)
	@MultiORMColumn({ type: 'varchar', length: 96 })
	key!: string;

	@ApiProperty({ type: () => String, maxLength: 24 })
	@IsString()
	@MaxLength(24)
	@MultiORMColumn({ type: 'varchar', length: 24 })
	version!: string;

	@ApiProperty({ type: () => String, maxLength: 160 })
	@IsString()
	@MaxLength(160)
	@MultiORMColumn({ type: 'varchar', length: 160 })
	name!: string;

	/** ISO 3166-1 alpha-2. None: for any country. */
	@ApiPropertyOptional({ type: () => String, maxLength: 2 })
	@IsOptional()
	@IsString()
	@MaxLength(2)
	@MultiORMColumn({ type: 'varchar', length: 2, nullable: true })
	countryCode?: string | null;

	/** The language codes its names are written in. */
	@ApiProperty({ type: () => String, isArray: true })
	@IsArray()
	@IsString({ each: true })
	@JsonColumn<string[]>({ forceType: 'text' })
	languages!: string[];

	@ApiProperty({ enum: ChartTemplateReviewStatus })
	@IsEnum(ChartTemplateReviewStatus)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	reviewStatus!: ChartTemplateReviewStatus;

	@ApiProperty({ enum: ChartTemplateOrigin })
	@IsEnum(ChartTemplateOrigin)
	@MultiORMColumn({ type: 'varchar', length: 16 })
	origin!: ChartTemplateOrigin;

	/** The organizations it is offered to. None: all of them. */
	@ApiPropertyOptional({ type: () => String, isArray: true })
	@IsOptional()
	@IsArray()
	@IsUUID(undefined, { each: true })
	@JsonColumn<ID[]>({ nullable: true, forceType: 'text' })
	organizationAllowList?: ID[] | null;

	/** The accounts, categories, designations and suggested rules applying it creates. */
	@ApiProperty({ type: () => Object })
	@JsonColumn<IChartTemplateDocument>({ forceType: isMySQL() ? 'json' : 'text' })
	document!: IChartTemplateDocument;
}
