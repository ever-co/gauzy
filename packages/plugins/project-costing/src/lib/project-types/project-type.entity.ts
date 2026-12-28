import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ID, IProjectType, ProjectBillingEnum, ProjectProgressMethod } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	TaskTemplate,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmProjectTypeRepository } from './repository/mikro-orm-project-type.repository';

/**
 * A kind of project (`project_type`): what a new project of it starts with, and what lists and reports group by. A
 * type no longer offered is made inactive; its projects keep it.
 */
@MultiORMEntity('project_type', { mikroOrmRepository: () => MikroOrmProjectTypeRepository })
@MultiORMPartialUniqueIndex('UQ_project_type_organization_name', ['organizationId', 'name'], '"deletedAt" IS NULL', [
	'organizationId',
	'name',
	'deletedKey'
])
@MigrationKeyColumns(DELETED_KEY)
export class ProjectType extends TenantOrganizationBaseEntity implements IProjectType {
	@ApiProperty({ type: () => String, maxLength: 120 })
	@IsNotEmpty()
	@IsString()
	@MaxLength(120)
	@MultiORMColumn({ type: 'varchar', length: 120 })
	name!: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	@ApiPropertyOptional({ enum: ProjectProgressMethod })
	@IsOptional()
	@IsEnum(ProjectProgressMethod)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	defaultProgressMethod?: ProjectProgressMethod | null;

	@ApiPropertyOptional({ enum: ProjectBillingEnum })
	@IsOptional()
	@IsEnum(ProjectBillingEnum)
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	defaultBillingMethod?: ProjectBillingEnum | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The template a new project of the type starts from. */
	@MultiORMManyToOne(() => TaskTemplate, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn()
	defaultTemplate?: TaskTemplate | null;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ProjectType) => it.defaultTemplate)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	defaultTemplateId?: ID | null;
}
