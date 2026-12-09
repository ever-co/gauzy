import { VersionColumn } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { ITaskTemplate, ITaskTemplateDependency, ITaskTemplateTask, TaskTemplateKindEnum } from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMOneToMany } from '../core/decorators/entity';
import { MikroOrmVersionProperty } from '../concurrency/mikro-orm-version-property.decorator';
import { TaskTemplateTask } from './task-template-task.entity';
import { TaskTemplateDependency } from './task-template-dependency.entity';
import { MikroOrmTaskTemplateRepository } from './repository/mikro-orm-task-template.repository';

/**
 * A reusable plan of tasks (`task_template`), shared by project templates and by employee onboarding and
 * separation. The feature that owns a kind keeps its own facts in a table of its own beside this one.
 */
@MultiORMEntity('task_template', { mikroOrmRepository: () => MikroOrmTaskTemplateRepository })
@ColumnIndex('IDX_task_template_organization_kind', ['organizationId', 'kind'])
export class TaskTemplate extends TenantOrganizationBaseEntity implements ITaskTemplate {
	@ApiProperty({ enum: TaskTemplateKindEnum })
	@IsEnum(TaskTemplateKindEnum)
	@MultiORMColumn({ type: 'varchar', length: 24 })
	kind: TaskTemplateKindEnum;

	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	name: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	@ApiPropertyOptional({
		type: () => Number,
		description: 'Optimistic-concurrency version: the edit is refused (409) when the stored row has moved on',
		example: 1
	})
	@IsOptional()
	@IsInt()
	@Min(1)
	@VersionColumn({ default: 1 })
	@MikroOrmVersionProperty()
	version?: number;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	/** The tasks of the template. They go with it. */
	@MultiORMOneToMany(() => TaskTemplateTask, (it) => it.template, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	tasks?: ITaskTemplateTask[];

	/** The dependencies between its tasks. They go with it. */
	@MultiORMOneToMany(() => TaskTemplateDependency, (it) => it.template, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	dependencies?: ITaskTemplateDependency[];
}
