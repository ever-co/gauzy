import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsBoolean,
	IsInt,
	IsNotEmpty,
	IsNumber,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min
} from 'class-validator';
import { ID, IIssueType, IRole, ITaskTemplate, ITaskTemplateTask } from '@gauzy/contracts';
import { IssueType, Role, TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../core/decorators/entity';
import { ColumnNumericTransformerPipe } from '../shared/pipes';
import { TaskTemplate } from './task-template.entity';
import { TASK_TEMPLATE_MAX_WORKING_DAYS } from './task-template-plan';
import { MikroOrmTaskTemplateTaskRepository } from './repository/mikro-orm-task-template-task.repository';

/** The longest task key: keys are short names a template author types, such as `design` or `qa-2`. */
export const TASK_TEMPLATE_KEY_MAX_LENGTH = 40;

/**
 * One task of a template (`task_template_task`). Tasks name their parent and their dependencies by key, unique
 * within the template, so the plan holds no task id until it is instantiated.
 */
@MultiORMEntity('task_template_task', { mikroOrmRepository: () => MikroOrmTaskTemplateTaskRepository })
@ColumnIndex('UQ_task_template_task_template_key', ['templateId', 'key'], { unique: true })
export class TaskTemplateTask extends TenantOrganizationBaseEntity implements ITaskTemplateTask {
	@ApiProperty({ type: () => String, maxLength: TASK_TEMPLATE_KEY_MAX_LENGTH })
	@IsNotEmpty()
	@IsString()
	@MaxLength(TASK_TEMPLATE_KEY_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: TASK_TEMPLATE_KEY_MAX_LENGTH })
	key: string;

	@ApiPropertyOptional({ type: () => String, maxLength: TASK_TEMPLATE_KEY_MAX_LENGTH })
	@IsOptional()
	@IsString()
	@MaxLength(TASK_TEMPLATE_KEY_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: TASK_TEMPLATE_KEY_MAX_LENGTH, nullable: true })
	parentKey?: string | null;

	@ApiPropertyOptional({ type: () => String, maxLength: TASK_TEMPLATE_KEY_MAX_LENGTH })
	@IsOptional()
	@IsString()
	@MaxLength(TASK_TEMPLATE_KEY_MAX_LENGTH)
	@MultiORMColumn({ type: 'varchar', length: TASK_TEMPLATE_KEY_MAX_LENGTH, nullable: true })
	moduleKey?: string | null;

	@ApiProperty({ type: () => String })
	@IsNotEmpty()
	@IsString()
	@MaxLength(255)
	@MultiORMColumn({ type: 'varchar', length: 255 })
	title: string;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsString()
	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	@ApiProperty({
		type: () => Number,
		minimum: -TASK_TEMPLATE_MAX_WORKING_DAYS,
		maximum: TASK_TEMPLATE_MAX_WORKING_DAYS
	})
	@IsInt()
	@Min(-TASK_TEMPLATE_MAX_WORKING_DAYS)
	@Max(TASK_TEMPLATE_MAX_WORKING_DAYS)
	@MultiORMColumn({ type: 'integer', default: 0 })
	offsetDays: number;

	@ApiProperty({ type: () => Number, minimum: 0, maximum: TASK_TEMPLATE_MAX_WORKING_DAYS })
	@IsInt()
	@Min(0)
	@Max(TASK_TEMPLATE_MAX_WORKING_DAYS)
	@MultiORMColumn({ type: 'integer', default: 1 })
	durationDays: number;

	@ApiPropertyOptional({ type: () => Number, description: 'Estimated effort, in hours' })
	@IsOptional()
	@IsNumber()
	@Min(0)
	@MultiORMColumn({
		type: 'numeric',
		precision: 12,
		scale: 2,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	estimate?: number | null;

	@ApiPropertyOptional({ type: () => Number })
	@IsOptional()
	@IsNumber()
	@Min(0)
	@MultiORMColumn({
		type: 'numeric',
		precision: 9,
		scale: 4,
		nullable: true,
		transformer: new ColumnNumericTransformerPipe()
	})
	weight?: number | null;

	@ApiPropertyOptional({ type: () => Boolean })
	@IsOptional()
	@IsBoolean()
	@MultiORMColumn({ type: 'boolean', default: false })
	isMilestone?: boolean;

	@ApiProperty({ type: () => Number })
	@IsInt()
	@MultiORMColumn({ type: 'integer', default: 0 })
	sortOrder: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	/** The template the task belongs to. The task goes with it. */
	@MultiORMManyToOne(() => TaskTemplate, (it) => it.tasks, {
		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	template?: ITaskTemplate;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: TaskTemplateTask) => it.template)
	@MultiORMColumn({ relationId: true })
	templateId: ID;

	/** The issue type the created task takes. A deleted issue type leaves the task without one. */
	@MultiORMManyToOne(() => IssueType, {
		/** Indicates if the relation column value can be nullable or not. */
		nullable: true,

		/** Database cascade action on delete. */
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	issueType?: IIssueType;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TaskTemplateTask) => it.issueType)
	@ColumnIndex('IDX_task_template_task_issue_type')
	@MultiORMColumn({ nullable: true, relationId: true })
	issueTypeId?: ID | null;

	/** The role whose holder the owning feature assigns the task to. A deleted role leaves the task unassigned. */
	@MultiORMManyToOne(() => Role, {
		/** Indicates if the relation column value can be nullable or not. */
		nullable: true,

		/** Database cascade action on delete. */
		onDelete: 'SET NULL'
	})
	@JoinColumn()
	assigneeRole?: IRole;

	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: TaskTemplateTask) => it.assigneeRole)
	@ColumnIndex('IDX_task_template_task_assignee_role')
	@MultiORMColumn({ nullable: true, relationId: true })
	assigneeRoleId?: ID | null;
}
