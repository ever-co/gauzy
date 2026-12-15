import { NgModule } from '@angular/core';
import { DragDropModule } from '@angular/cdk/drag-drop';
import { NgxPermissionsModule } from 'ngx-permissions';
import { NgSelectModule } from '@ng-select/ng-select';
import {
	NbTooltipModule,
	NbBadgeModule,
	NbCardModule,
	NbButtonModule,
	NbRadioModule,
	NbAccordionModule,
	NbIconModule,
	NbInputModule,
	NbSelectModule,
	NbTabsetModule,
	NbActionsModule,
	NbDialogModule,
	NbListModule,
	NbContextMenuModule,
	NbSpinnerModule,
	NbDatepickerModule,
	NbPopoverModule
} from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import {
	SmartDataViewLayoutModule,
	AddTaskDialogModule,
	CardGridModule,
	EmployeeMultiSelectModule,
	FavoriteToggleModule,
	GauzyEditableGridModule,
	ProjectSelectModule,
	RecordViewModule,
	RichTextEditorModule,
	SharedModule,
	SprintSelectComponent,
	TableFiltersModule,
	TagsColorInputModule,
	TaskNumberFieldModule,
	TaskPrioritySelectModule,
	TaskSelectModule,
	TaskSizeSelectModule,
	TaskStatusSelectModule,
	TasksSprintSettingsViewModule,
	UserFormsModule,
	TableComponentsModule
} from '@gauzy/ui-core/shared';
// Record-side Documents panel (spec 00 §6.14 R-LNK-02). Standalone, so it is
// imported directly — the Documents hub module is never pulled in here.
import { DocumentLinksPanelComponent } from '@gauzy/plugin-docs-ui';
// The extension slot plugins add their actions to the task page through ("Send to chat"). Standalone.
import { PageExtensionSlotComponent } from '@gauzy/plugin-ui';
// The employee page's hours chart, which the task page draws for the task. Standalone.
import { EmployeeHoursChartComponent } from '../employees/view-employee/employee-hours-chart/employee-hours-chart.component';
// The project page's board and activity feed, which the task page draws for the task and its subtasks. Standalone.
import { ProjectBoardComponent } from '../projects/components/project-view/project-board/project-board.component';
import { ProjectActivityComponent } from '../projects/components/project-view/project-activity/project-activity.component';
import { SelectOptionsAtStartDirective } from '../projects/components/project-view/project-board/select-options-at-start.directive';
// The project page's comments, which the task page's Comments tab draws for the task. Standalone.
import { EntityCommentsComponent } from '../shared/entity-comments/entity-comments.component';
import { TaskComponent } from './components/task/task.component';
import { TaskViewHeaderComponent } from './components/task-view/task-view-header.component';
import { TaskViewPageComponent } from './components/task-view/task-view-page.component';
// GARD-WYŁ (podgląd): import { TaskChecklistComponent } from './components/task-view/task-checklist/task-checklist.component';
// GARD-WYŁ (podgląd): import { TaskRecurrenceComponent } from './components/task-view/task-recurrence/task-recurrence.component';
import { TaskDocumentsComponent } from './components/task-view/task-documents/task-documents.component';
// GARD-WYŁ (podgląd): import { WorkflowButtonsSettingsComponent } from './components/task/task-settings/workflow-buttons/workflow-buttons-settings.component';
// GARD-WYŁ (podgląd): import { TaskWorkflowButtonsComponent } from './components/task-view/task-workflow-buttons/task-workflow-buttons.component';
// GARD-WYŁ (podgląd): import { TaskFollowComponent } from './components/task-view/task-follow/task-follow.component';
import { TasksRoutingModule } from './tasks-routing.module';
import { MyTaskDialogComponent } from './components/my-task-dialog/my-task-dialog.component';
import { TeamTaskDialogComponent } from './components/team-task-dialog/team-task-dialog.component';
import { TaskSettingsComponent } from './components/task/task-settings/task-settings.component';
import { ProjectViewComponent } from './components/task/task-settings/project-view/project-view.component';
import { TasksSprintViewComponent } from './components/task/tasks-layouts/tasks-sprint-view/tasks-sprint-view.component';
import { SprintTaskComponent } from './components/task/tasks-layouts/tasks-sprint-view/task/task.component';
// GARD-WYŁ (podgląd): import { CompleteSprintDialogComponent } from './components/task/tasks-layouts/tasks-sprint-view/complete-sprint-dialog/complete-sprint-dialog.component';

@NgModule({
	declarations: [
		TaskComponent,
		TaskViewPageComponent,
		MyTaskDialogComponent,
		TeamTaskDialogComponent,
		TaskSettingsComponent,
		ProjectViewComponent,
		TasksSprintViewComponent,
		SprintTaskComponent,
		// GARD-WYŁ (podgląd): CompleteSprintDialogComponent
	],
	imports: [
		TaskViewHeaderComponent,
		// GARD-WYŁ (podgląd): TaskChecklistComponent,
		// GARD-WYŁ (podgląd): TaskRecurrenceComponent,
		TaskDocumentsComponent,
		// GARD-WYŁ (podgląd): WorkflowButtonsSettingsComponent,
		// GARD-WYŁ (podgląd): TaskWorkflowButtonsComponent,
		// GARD-WYŁ (podgląd): TaskFollowComponent,
		NbTooltipModule,
		NbBadgeModule,
		NbCardModule,
		NbButtonModule,
		NbRadioModule,
		NbAccordionModule,
		NbIconModule,
		NbInputModule,
		NbSelectModule,
		NbTabsetModule,
		NbActionsModule,
		NbDialogModule.forRoot(),
		NbListModule,
		NbContextMenuModule,
		NbSpinnerModule,
		NbDatepickerModule,
		NbPopoverModule,
		NgSelectModule,
		DragDropModule,
		NgxPermissionsModule.forChild(),
		RichTextEditorModule,
		TranslatePipe,
		TasksRoutingModule,
		TableComponentsModule,
		TagsColorInputModule,
		TaskSelectModule,
		SharedModule,
		UserFormsModule,
		CardGridModule,
		AddTaskDialogModule,
		RecordViewModule,
		EmployeeMultiSelectModule,
		FavoriteToggleModule,
		GauzyEditableGridModule,
		TasksSprintSettingsViewModule,
		TableFiltersModule,
		SmartDataViewLayoutModule,
		ProjectSelectModule,
		TaskPrioritySelectModule,
		TaskSizeSelectModule,
		TaskStatusSelectModule,
		SprintSelectComponent,
		TaskNumberFieldModule,
		DocumentLinksPanelComponent,
		PageExtensionSlotComponent,
		EmployeeHoursChartComponent,
		ProjectBoardComponent,
		ProjectActivityComponent,
		SelectOptionsAtStartDirective,
		EntityCommentsComponent
	]
})
export class TasksModule {}
