import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { OfficialHolidayModule } from '../official-holiday/official-holiday.module';
import { OrganizationProjectModule } from '../organization-project/organization-project.module';
import { TaskTemplate } from './task-template.entity';
import { TaskTemplateTask } from './task-template-task.entity';
import { TaskTemplateDependency } from './task-template-dependency.entity';
import { TaskTemplateService } from './task-template.service';
import { TypeOrmTaskTemplateRepository } from './repository/type-orm-task-template.repository';
import { MikroOrmTaskTemplateRepository } from './repository/mikro-orm-task-template.repository';
import { TypeOrmTaskTemplateTaskRepository } from './repository/type-orm-task-template-task.repository';
import { MikroOrmTaskTemplateTaskRepository } from './repository/mikro-orm-task-template-task.repository';
import { TypeOrmTaskTemplateDependencyRepository } from './repository/type-orm-task-template-dependency.repository';
import { MikroOrmTaskTemplateDependencyRepository } from './repository/mikro-orm-task-template-dependency.repository';

const ENTITIES = [TaskTemplate, TaskTemplateTask, TaskTemplateDependency];

const REPOSITORIES = [
	TypeOrmTaskTemplateRepository,
	MikroOrmTaskTemplateRepository,
	TypeOrmTaskTemplateTaskRepository,
	MikroOrmTaskTemplateTaskRepository,
	TypeOrmTaskTemplateDependencyRepository,
	MikroOrmTaskTemplateDependencyRepository
];

/**
 * The task templates shared by project templates and by employee onboarding and separation.
 *
 * It declares no route: the features that own a kind of template expose their own, under their own permissions, so
 * nothing here is reachable until one of them is loaded. The tasks an instantiation creates go through the task and
 * linked-issue create commands, whose handlers the task modules register on the shared command bus.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature(ENTITIES),
		MikroOrmModule.forFeature(ENTITIES),
		OfficialHolidayModule,
		OrganizationProjectModule,
		CqrsModule
	],
	providers: [TaskTemplateService, ...REPOSITORIES],
	exports: [TaskTemplateService, ...REPOSITORIES]
})
export class TaskTemplateModule {}
