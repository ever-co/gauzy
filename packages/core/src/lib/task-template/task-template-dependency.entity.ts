import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';
import { ID, ITaskTemplate, ITaskTemplateDependency, TaskTemplateDependencyKindEnum } from '@gauzy/contracts';
import { TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../core/decorators/entity';
import { TaskTemplate } from './task-template.entity';
import { TASK_TEMPLATE_KEY_MAX_LENGTH } from './task-template-task.entity';
import { MikroOrmTaskTemplateDependencyRepository } from './repository/mikro-orm-task-template-dependency.repository';

/**
 * A dependency between two tasks of a template (`task_template_dependency`), by their keys: the task `toKey` names
 * waits on the task `fromKey` names, by the kind and the lag stated here.
 */
@MultiORMEntity('task_template_dependency', { mikroOrmRepository: () => MikroOrmTaskTemplateDependencyRepository })
@ColumnIndex('UQ_task_template_dependency_template_from_to', ['templateId', 'fromKey', 'toKey'], { unique: true })
export class TaskTemplateDependency extends TenantOrganizationBaseEntity implements ITaskTemplateDependency {
	@ApiProperty({ type: () => String, maxLength: TASK_TEMPLATE_KEY_MAX_LENGTH })
	@IsNotEmpty()
	@IsString()
	@MaxLength(TASK_TEMPLATE_KEY_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: TASK_TEMPLATE_KEY_MAX_LENGTH })
	fromKey: string;

	@ApiProperty({ type: () => String, maxLength: TASK_TEMPLATE_KEY_MAX_LENGTH })
	@IsNotEmpty()
	@IsString()
	@MaxLength(TASK_TEMPLATE_KEY_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: TASK_TEMPLATE_KEY_MAX_LENGTH })
	toKey: string;

	@ApiProperty({ enum: TaskTemplateDependencyKindEnum })
	@IsEnum(TaskTemplateDependencyKindEnum)
	@MultiORMColumn({ type: 'varchar', length: 2, default: TaskTemplateDependencyKindEnum.FINISH_TO_START })
	kind: TaskTemplateDependencyKindEnum;

	@ApiProperty({ type: () => Number })
	@IsInt()
	@MultiORMColumn({ type: 'integer', default: 0 })
	lagDays: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The template the dependency belongs to. It goes with it. */
	@MultiORMManyToOne(() => TaskTemplate, (it) => it.dependencies, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	template?: ITaskTemplate;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TaskTemplateDependency) => it.template)
	@MultiORMColumn({ relationId: true })
	templateId: ID;
}
