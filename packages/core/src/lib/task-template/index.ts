// The entities are exported with every other core entity, from `core/entities/internal`.
export * from './task-template.module';
export * from './repository/type-orm-task-template.repository';
export * from './repository/mikro-orm-task-template.repository';
export * from './repository/type-orm-task-template-task.repository';
export * from './repository/mikro-orm-task-template-task.repository';
export * from './repository/type-orm-task-template-dependency.repository';
export * from './repository/mikro-orm-task-template-dependency.repository';
export * from './task-template.service';
export { OfficialHolidayWorkingCalendar, WorkingDayLine, workingDaySpanOf } from './task-template-dates';
export type { IWorkingDaySpan } from './task-template-dates';
export { planTemplate, TASK_TEMPLATE_MAX_WORKING_DAYS } from './task-template-plan';
export type { IPlannedTemplateLink, IPlannedTemplateTask, ITemplatePlan } from './task-template-plan';
